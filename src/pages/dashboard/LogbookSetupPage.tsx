import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Papa from 'papaparse';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, FileUp, Plus, Trash2 } from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { useToast } from '../../context/ToastContext';
import { ApiError, apiFetch } from '../../lib/api';
import { formatDateIN, formatINR } from '../../lib/format';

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
}

interface PaymentDraft {
  tenantKey: string;
  amount: string | number;
  paidAt: string;
  method: 'CASH' | 'UPI' | 'BANK' | 'ONLINE' | 'UNKNOWN';
  reference: string;
}

interface SetupBed {
  id: number;
  floorNumber: number;
  floorName: string;
  roomNumber: string;
  bedLabel: string;
  status: 'VACANT' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE';
}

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

const today = new Date().toISOString().slice(0, 10);
const emptyTenant = (index: number): TenantDraft => ({
  key: `resident-${index}`,
  name: '',
  phone: '',
  email: '',
  floorNumber: '',
  roomNumber: '',
  bedLabel: '',
  joinDate: today,
  monthlyRent: '',
  dueDate: '',
  openingBalance: 0,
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

  const setupUrl = `/api/properties/${id}/logbook`;
  const tenantKeys = useMemo(() => tenants.map((tenant) => tenant.key), [tenants]);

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

  const resetReview = () => {
    setReview(null);
    setConfirmed(false);
  };

  const updateTenant = (index: number, patch: Partial<TenantDraft>) => {
    setTenants((current) => current.map((tenant, row) => (row === index ? { ...tenant, ...patch } : tenant)));
    resetReview();
  };

  const updatePayment = (index: number, patch: Partial<PaymentDraft>) => {
    setPayments((current) => current.map((payment, row) => (row === index ? { ...payment, ...patch } : payment)));
    resetReview();
  };

  const handleTenantCsv = async (file?: File) => {
    if (!file) return;
    setUploading('tenants');
    try {
      const rows = await parseCsv(file);
      const imported = rows.map((row, index) => ({
        key: row.key?.trim() || `resident-${index + 1}`,
        name: row.name?.trim() || '',
        phone: row.phone?.trim() || '',
        email: row.email?.trim() || '',
        floorNumber: row.floorNumber?.trim() || '',
        roomNumber: row.roomNumber?.trim() || '',
        bedLabel: row.bedLabel?.trim() || '',
        joinDate: row.joinDate?.trim() || '',
        monthlyRent: row.monthlyRent?.trim() || '',
        dueDate: row.dueDate?.trim() || '',
        openingBalance: row.openingBalance?.trim() || 0,
      }));
      setTenants(imported.length ? imported : [emptyTenant(1)]);
      resetReview();
      showToast(`Loaded ${imported.length} resident rows. Review them before continuing.`, 'success');
    } catch (error: any) {
      showToast(error.message || 'Could not read the resident CSV.', 'error');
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
      resetReview();
      showToast(`Loaded ${imported.length} historical payment rows. Review them before continuing.`, 'success');
    } catch (error: any) {
      showToast(error.message || 'Could not read the historical payment CSV.', 'error');
    } finally {
      setUploading(null);
    }
  };

  const payload = () => existingData?.totalRecords
    ? { mode: 'ADOPT_EXISTING' as const, tenants: [], payments: [] }
    : {
        mode: 'IMPORT' as const,
        tenants: tenants.map(({ key, name, phone, email, floorNumber, roomNumber, bedLabel, joinDate, monthlyRent, dueDate, openingBalance }) => ({
          key,
          name,
          phone,
          email,
          floorNumber,
          roomNumber,
          bedLabel,
          joinDate,
          monthlyRent,
          dueDate,
          openingBalance,
        })),
        payments,
      };

  const validateSetup = async () => {
    setBusy(true);
    try {
      const result = await apiFetch<Review>(`${setupUrl}/preview`, {
        method: 'POST',
        body: JSON.stringify(payload()),
      });
      setReview(result);
      setConfirmed(false);
      if (result.issues.length) showToast('Correct the highlighted logbook issues, then review again.', 'error');
      else showToast('Logbook data is ready for Owner confirmation.', 'success');
    } catch (error: any) {
      const issues = (error as ApiError).data?.issues as SetupIssue[] | undefined;
      setReview({
        issues: issues || [{ rowType: 'setup', message: error.message || 'Could not validate logbook data.' }],
        summary: { tenants: tenants.length, occupiedBeds: 0, outstandingRent: 0, historicalPayments: 0 },
      });
      showToast(error.message || 'Could not validate logbook data.', 'error');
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
      showToast('Hostel activated cleanly with zero initial residents. You can now add or invite students.', 'success');
      await loadSetup();
    } catch (error: any) {
      showToast(error.message || 'Could not activate empty hostel.', 'error');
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
      showToast('Logbook setup activated. Billing automation is now enabled.', 'success');
      await loadSetup();
    } catch (error: any) {
      const issues = (error as ApiError).data?.issues as SetupIssue[] | undefined;
      if (issues?.length) setReview((current) => current ? { ...current, issues } : current);
      showToast(error.message || 'Could not activate logbook setup.', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (loading) {
    return (
      <DashboardLayout title="Logbook setup" breadcrumb="Home / Hostels / Logbook">
        <div className="h-48 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-900" />
      </DashboardLayout>
    );
  }

  if (!property) {
    return (
      <DashboardLayout title="Logbook setup" breadcrumb="Home / Hostels / Logbook">
        <ErrorRetryCard
          title="Could not load logbook setup"
          message={loadError || 'Property could not be loaded.'}
          onRetry={() => void loadSetup()}
        />
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout title="Existing hostel setup" breadcrumb={`Home / Hostels / ${property.name} / Logbook`}>
      <div className="mx-auto max-w-5xl space-y-5">
        <Link to="/dashboard/properties" className="inline-flex items-center gap-2 text-sm font-medium text-[#065F46] hover:text-teal-800 dark:text-emerald-300">
          <ArrowLeft className="h-4 w-4" /> Back to hostels
        </Link>

        {property.automationEnabled && property.logbookActivatedAt && property.logbookActivatedByUserId ? (
          <section className="space-y-4 rounded-xl border border-emerald-200 bg-emerald-50 p-5 dark:border-emerald-900 dark:bg-emerald-950/30">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-700 dark:text-emerald-300" />
              <div>
                <h2 className="font-semibold text-emerald-950 dark:text-emerald-100">Setup is active</h2>
                <p className="mt-1 text-sm text-emerald-900 dark:text-emerald-200">
                  Billing automation is enabled for {property.name}.
                  {property.logbookActivatedAt ? ` Activated ${formatDateIN(property.logbookActivatedAt)}.` : ''}
                </p>
                <p className="mt-1.5 text-xs text-emerald-800 dark:text-emerald-300">
                  Need to log past moved-out residents or closed branches without occupying active beds or sending alerts?
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link
                    to={`/dashboard/tenants?historical=1&propertyId=${property.id}`}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-[#065F46] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#064E3B]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add Previous Stay
                  </Link>
                  <Link
                    to="/dashboard/properties#archived-hostels"
                    className="inline-flex min-h-9 items-center rounded-lg border border-emerald-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-100 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-200"
                  >
                    Manage Old / Closed Hostels
                  </Link>
                </div>
              </div>
            </div>
          </section>
        ) : (
          <>
            <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-100">
              {existingData?.totalRecords
                ? 'Existing residents and ledger records were found. Billing stays disabled until you review and explicitly adopt the current records. Adoption preserves them and does not import, rewrite, or generate invoices or payments.'
                : 'Billing automation, rent reminders and resident invitations remain disabled until you review and activate this setup. Add rooms and beds in the hostel page before importing resident assignments.'}
            </section>

            {existingData?.totalRecords ? (
              <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <h2 className="font-semibold text-slate-900 dark:text-white">Current records to review</h2>
                <p className="mt-1 text-xs text-slate-500">Compare these counts with the resident and billing pages before confirming.</p>
                <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Residents (active)</p><p className="mt-1 font-semibold">{existingData.activeTenantCount} / {existingData.tenantCount}</p></div>
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Invoices (normal / opening)</p><p className="mt-1 font-semibold">{existingData.normalInvoiceCount} / {existingData.openingBalanceInvoiceCount}</p></div>
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Payments (normal / historical)</p><p className="mt-1 font-semibold">{existingData.normalPaymentCount} / {existingData.historicalPaymentCount}</p></div>
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Total ledger records</p><p className="mt-1 font-semibold">{existingData.totalRecords}</p></div>
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Invoice amounts / paid</p><p className="mt-1 font-semibold">{formatINR(existingData.invoiceAmountTotal)} / {formatINR(existingData.invoicePaidAmountTotal)}</p></div>
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Recorded payments</p><p className="mt-1 font-semibold">{formatINR(existingData.paymentAmountTotal)}</p></div>
                  <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Historical import total</p><p className="mt-1 font-semibold">{formatINR(existingData.historicalPaymentAmount)}</p></div>
                </div>
              </section>
            ) : (
            <>
              <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-semibold text-slate-900 dark:text-white">Import existing records</h2>
                  <p className="mt-1 text-xs text-slate-500">Use YYYY-MM-DD dates. Amounts are whole rupees. Keep a separate row for each known historical payment.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => downloadCsv('pgmantra-residents-template.csv', ['key', 'name', 'phone', 'email', 'floorNumber', 'roomNumber', 'bedLabel', 'joinDate', 'monthlyRent', 'dueDate', 'openingBalance'])} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200">
                    Resident CSV template
                  </button>
                  <button type="button" onClick={() => downloadCsv('pgmantra-payments-template.csv', ['tenantKey', 'amount', 'paidAt', 'method', 'reference'])} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200">
                    Payment CSV template
                  </button>
                </div>
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-3 text-sm text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200">
                  <FileUp className="h-4 w-4" /> {uploading === 'tenants' ? 'Reading residents…' : 'Import residents CSV'}
                  <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(event) => { void handleTenantCsv(event.target.files?.[0]); event.currentTarget.value = ''; }} />
                </label>
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 px-3 py-3 text-sm text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200">
                  <FileUp className="h-4 w-4" /> {uploading === 'payments' ? 'Reading payments…' : 'Import historical payments CSV'}
                  <input type="file" accept=".csv,text/csv" className="sr-only" onChange={(event) => { void handlePaymentCsv(event.target.files?.[0]); event.currentTarget.value = ''; }} />
                </label>
              </div>
            </section>

            <section className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-slate-900 dark:text-white">Residents and opening balances</h2>
                  <p className="text-xs text-slate-500">Opening outstanding is the balance still due after historical payment rows below; imported payments remain separate from normal monthly invoices.</p>
                </div>
                <button type="button" onClick={() => { setTenants((current) => [...current, emptyTenant(nextTenantKey(current))]); resetReview(); }} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-[#065F46] px-3 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]">
                  <Plus className="h-4 w-4" /> Add resident
                </button>
              </div>

              {tenants.map((tenant, index) => {
                const matchingBeds = beds.filter((bed) => bed.roomNumber === tenant.roomNumber && bed.bedLabel === tenant.bedLabel);
                const selectedBed = tenant.floorNumber !== ''
                  ? matchingBeds.find((bed) => bed.floorNumber === Number(tenant.floorNumber))
                  : matchingBeds.length === 1 ? matchingBeds[0] : undefined;
                return (
                  <article key={`${tenant.key}-${index}`} className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                    <div className="mb-3 flex items-center justify-between">
                      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Resident {index + 1} · key {tenant.key || '(missing)'}</p>
                      {tenants.length > 1 && <button type="button" aria-label={`Remove resident ${index + 1}`} onClick={() => { setTenants((current) => current.filter((_, row) => row !== index)); resetReview(); }} className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>}
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      <label className="text-xs text-slate-600 dark:text-slate-300">Full name<input value={tenant.name} onChange={(event) => updateTenant(index, { name: event.target.value })} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm dark:border-slate-700 dark:bg-slate-950" /></label>
                      <label className="text-xs text-slate-600 dark:text-slate-300">Phone<input value={tenant.phone} onChange={(event) => updateTenant(index, { phone: event.target.value })} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm dark:border-slate-700 dark:bg-slate-950" /></label>
                      <label className="text-xs text-slate-600 dark:text-slate-300">Email<input type="email" value={tenant.email} onChange={(event) => updateTenant(index, { email: event.target.value })} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm dark:border-slate-700 dark:bg-slate-950" /></label>
                      <label className="text-xs text-slate-600 dark:text-slate-300">Floor, room and bed<Select value={selectedBed?.id ?? ''} onChange={(event) => { const bed = beds.find((item) => item.id === Number(event.target.value)); updateTenant(index, { floorNumber: bed?.floorNumber ?? '', roomNumber: bed?.roomNumber || '', bedLabel: bed?.bedLabel || '' }); }} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm dark:border-slate-700 dark:bg-slate-950"><option value="">Select a bed</option>{beds.map((bed) => <option key={bed.id} value={bed.id} disabled={bed.status === 'OCCUPIED' || bed.status === 'MAINTENANCE'}>{bed.floorName} · Room {bed.roomNumber} · {bed.bedLabel} ({bed.status.toLowerCase()})</option>)}</Select></label>
                      <label className="text-xs text-slate-600 dark:text-slate-300">Joining date<input type="date" value={tenant.joinDate} onChange={(event) => updateTenant(index, { joinDate: event.target.value })} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm dark:border-slate-700 dark:bg-slate-950" /></label>
                      <label className="text-xs text-slate-600 dark:text-slate-300">Monthly rent<input type="number" min="1000" value={tenant.monthlyRent} onChange={(event) => updateTenant(index, { monthlyRent: event.target.value })} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm dark:border-slate-700 dark:bg-slate-950" /></label>
                      <label className="text-xs text-slate-600 dark:text-slate-300">Balance due date<input type="date" value={tenant.dueDate} onChange={(event) => updateTenant(index, { dueDate: event.target.value })} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm dark:border-slate-700 dark:bg-slate-950" /></label>
                      <label className="text-xs text-slate-600 dark:text-slate-300">Opening outstanding balance<input type="number" min="0" value={tenant.openingBalance} onChange={(event) => updateTenant(index, { openingBalance: event.target.value })} className="mt-1 min-h-10 w-full rounded-lg border border-slate-300 px-3 text-sm dark:border-slate-700 dark:bg-slate-950" /></label>
                    </div>
                  </article>
                );
              })}
            </section>

            <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="font-semibold text-slate-900 dark:text-white">Historical payments</h2>
                  <p className="text-xs text-slate-500">Only enter payments supported by your records. Unknown methods stay marked as unknown.</p>
                </div>
                <button type="button" onClick={() => { setPayments((current) => [...current, { tenantKey: tenantKeys[0] || '', amount: '', paidAt: '', method: 'UNKNOWN', reference: '' }]); resetReview(); }} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">
                  <Plus className="h-4 w-4" /> Add payment
                </button>
              </div>
              {payments.length === 0 ? <p className="text-sm text-slate-500">No historical payment records added.</p> : payments.map((payment, index) => (
                <div key={index} className="grid gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-5 dark:bg-slate-950">
                  <Select value={payment.tenantKey} onChange={(event) => updatePayment(index, { tenantKey: event.target.value })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-700 dark:bg-slate-900">{tenantKeys.map((key) => <option key={key} value={key}>{key}</option>)}</Select>
                  <input aria-label="Historical payment amount" type="number" min="1" value={payment.amount} onChange={(event) => updatePayment(index, { amount: event.target.value })} placeholder="Amount" className="min-h-10 rounded-lg border border-slate-300 px-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
                  <input aria-label="Historical payment date" type="date" value={payment.paidAt} onChange={(event) => updatePayment(index, { paidAt: event.target.value })} className="min-h-10 rounded-lg border border-slate-300 px-2 text-sm dark:border-slate-700 dark:bg-slate-900" />
                  <Select aria-label="Historical payment method" value={payment.method} onChange={(event) => updatePayment(index, { method: event.target.value as PaymentDraft['method'] })} className="min-h-10 rounded-lg border border-slate-300 bg-white px-2 text-sm dark:border-slate-700 dark:bg-slate-900"><option value="UNKNOWN">Not recorded</option><option value="CASH">Cash</option><option value="UPI">UPI</option><option value="BANK">Bank</option><option value="ONLINE">Online</option></Select>
                  <div className="flex gap-2"><input aria-label="Historical payment reference" value={payment.reference} onChange={(event) => updatePayment(index, { reference: event.target.value })} placeholder="Reference (optional)" className="min-h-10 min-w-0 flex-1 rounded-lg border border-slate-300 px-2 text-sm dark:border-slate-700 dark:bg-slate-900" /><button type="button" aria-label="Remove payment" onClick={() => { setPayments((current) => current.filter((_, row) => row !== index)); resetReview(); }} className="rounded p-2 text-slate-500 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button></div>
                </div>
              ))}
            </section>
            </>
            )}

            <div className="flex flex-wrap gap-3">
              <button type="button" disabled={busy || tenants.length === 0} onClick={() => void validateSetup()} className="min-h-11 rounded-lg bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] disabled:opacity-50">
                {busy ? 'Please wait…' : 'Validate and review'}
              </button>
              {!existingData?.totalRecords && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void activateEmptyHostel()}
                  className="min-h-11 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-2 text-sm font-semibold text-[#065F46] hover:bg-emerald-100 disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200"
                >
                  {busy ? 'Activating…' : 'Start Fresh (Brand-New Empty Hostel)'}
                </button>
              )}
            </div>

            {review && (
              <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
                <div>
                  <h2 className="font-semibold text-slate-900 dark:text-white">Setup review</h2>
                  <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {review.existingData ? (
                      <>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Residents</p><p className="mt-1 font-semibold">{review.existingData.activeTenantCount} / {review.existingData.tenantCount}</p></div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Invoices</p><p className="mt-1 font-semibold">{review.existingData.invoiceCount}</p></div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Payments</p><p className="mt-1 font-semibold">{review.existingData.paymentCount}</p></div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Historical payments</p><p className="mt-1 font-semibold">{review.existingData.historicalPaymentCount}</p></div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Invoiced / paid</p><p className="mt-1 font-semibold">{formatINR(review.existingData.invoiceAmountTotal)} / {formatINR(review.existingData.invoicePaidAmountTotal)}</p></div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Historical payment total</p><p className="mt-1 font-semibold">{formatINR(review.existingData.historicalPaymentAmount)}</p></div>
                      </>
                    ) : (
                      <>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Residents</p><p className="mt-1 font-semibold">{review.summary.tenants}</p></div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Occupied beds</p><p className="mt-1 font-semibold">{review.summary.occupiedBeds}</p></div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Opening outstanding</p><p className="mt-1 font-semibold">{formatINR(review.summary.outstandingRent)}</p></div>
                        <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-950"><p className="text-xs text-slate-500">Historical payments</p><p className="mt-1 font-semibold">{formatINR(review.summary.historicalPayments)}</p></div>
                      </>
                    )}
                  </div>
                </div>
                {review.issues.length > 0 ? (
                  <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 dark:border-red-900 dark:bg-red-950/30">
                    <p className="font-semibold text-red-800 dark:text-red-200">Correct these issues before activation</p>
                    <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-red-800 dark:text-red-200">
                      {review.issues.map((issue, index) => <li key={`${issue.rowType}-${issue.rowIndex}-${issue.field}-${index}`}>{issue.rowType === 'tenant' ? `Resident ${issue.rowIndex}` : issue.rowType === 'payment' ? `Payment ${issue.rowIndex}` : 'Setup'}{issue.field ? ` · ${issue.field}` : ''}: {issue.message}</li>)}
                    </ul>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <label className="flex items-start gap-2 text-sm text-slate-700 dark:text-slate-200">
                      <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} className="mt-0.5 h-4 w-4 accent-teal-700" />
                      {existingData?.totalRecords
                        ? 'I am the Owner and confirm I reviewed the current resident, invoice, and payment ledger. Adoption will preserve it without importing duplicates.'
                        : 'I am the Owner and confirm these existing resident, bed, rent, balance and payment records have been reviewed and verified.'}
                    </label>
                    <button type="button" disabled={!confirmed || busy} onClick={() => void activateSetup()} className="min-h-11 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-50">
                      {busy ? 'Activating…' : existingData?.totalRecords ? 'Confirm ledger and activate billing' : 'Confirm and activate billing'}
                    </button>
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
