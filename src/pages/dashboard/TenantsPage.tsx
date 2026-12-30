import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ColumnDef } from '@tanstack/react-table';
import { Check, Copy, Download, Link2, MessageCircle, Pencil, Plus, Search, Upload, X } from 'lucide-react';
import { AddHistoricalStayModal, type HistoricalPropertyOption } from '../../components/tenants/AddHistoricalStayModal';
import { SendManualWhatsappModal, type ManualWhatsappTarget } from '../../components/whatsapp/SendManualWhatsappModal';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { DataTable } from '../../components/ui/DataTable';
import { DuplicateConflictBanner } from '../../components/ui/DuplicateConflictBanner';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import {
  normalizeFrontendPhone10,
  parseDuplicateConflict,
  type DuplicateConflictInfo,
} from '../../lib/duplicateProtection';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { calculateAdmissionInvoice, deriveInvoiceStatus, validateMaskedIdNumber } from '../../lib/billing';
import { formatAccountLinkStatus, formatInvoiceStatus, formatTenantStatus } from '../../lib/dashboardHelpers';
import {
  formatBedLabel,
  formatDateIN,
  formatIndianPhone,
  formatINR,
  formatTitleCase,
} from '../../lib/format';
import { buildTenantsCsv, getTenantsCsvFilename } from '../../lib/tenantCsv';
import { uploadFileWithProgress } from '../../lib/fileUpload';

interface TenantRow {
  id: number;
  name: string;
  phone: string | null;
  email: string | null;
  userId?: number | null;
  accountLinkStatus?: string;
  recordSource?: 'LIVE' | 'HISTORICAL_IMPORT';
  historicalRoomNumber?: string | null;
  historicalBedLabel?: string | null;
  notes?: string | null;
  historicalPaymentNotes?: string | null;
  propertyId: number;
  propertyName: string;
  propertyRecordStatus?: string;
  bedLabel: string;
  roomNumber: string;
  roomType?: string;
  status: 'ACTIVE' | 'NOTICE' | 'LEFT';
  monthlyRent: number | null;
  securityDeposit: number;
  joinDate: string;
  leaveDate?: string | null;
  balanceDue: number;
  paidTotal?: number;
  invoiceCount?: number;
  rentStatus?: string;
  whatsappNotificationOptOutAt?: string | null;
  occupation: string;
  companyOrCollege: string;
}

interface PropertyBrief {
  id: number;
  name: string;
  city?: string;
  recordStatus?: 'ACTIVE' | 'ARCHIVED';
  automationEnabled?: boolean;
}

interface BedOption {
  id: number;
  bedLabel: string;
  roomNumber: string;
  roomType: string;
  effectiveRent: number;
  roomRent: number;
  floorId: number;
  floorNumber: number;
  floorName: string;
  status: string;
  tenantName: string | null;
}

interface BedRoomGroup {
  key: string;
  floorId: number;
  floorName: string;
  roomNumber: string;
  roomType: string;
  roomRent: number;
  beds: BedOption[];
}

interface BedFloorOption {
  id: number;
  name: string;
  availableCount: number;
}

function isAssignableBed(bed: Pick<BedOption, 'status' | 'tenantName'>): boolean {
  return (bed.status === 'VACANT' || bed.status === 'RESERVED') && !bed.tenantName;
}

export function TenantsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, organization } = useAuth();
  const isOwner = user?.role === 'OWNER';
  const { language, tHeading } = useLanguage();
  const isTe = language === 'te';
  const { showToast } = useToast();

  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [properties, setProperties] = useState<PropertyBrief[]>([]);
  const [allHistoricalProperties, setAllHistoricalProperties] = useState<HistoricalPropertyOption[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState(
    searchParams.get('historical') === '1' ? 'HISTORICAL' : (searchParams.get('status') || 'ALL')
  );
  const [propertyFilter, setPropertyFilter] = useState(searchParams.get('propertyId') || '');
  const [dueOnly, setDueOnly] = useState(false);
  const [exportingCsv, setExportingCsv] = useState(false);
  const [historicalModalOpen, setHistoricalModalOpen] = useState(searchParams.get('historical') === '1');

  // Onboarding Wizard Modal
  const [wizardOpen, setWizardOpen] = useState(searchParams.get('new') === '1');
  const [step, setStep] = useState(1);
  const [bedOptions, setBedOptions] = useState<BedOption[]>([]);
  const [floorOptions, setFloorOptions] = useState<BedFloorOption[]>([]);
  const [bedMapLoading, setBedMapLoading] = useState(false);
  const [bedMapError, setBedMapError] = useState<string | null>(null);
  const [bedMapRetryCount, setBedMapRetryCount] = useState(0);
  const [selectedFloorId, setSelectedFloorId] = useState('ALL');
  const [roomSearch, setRoomSearch] = useState('');
  const [vacantRoomsOnly, setVacantRoomsOnly] = useState(true);
  const [uploadingId, setUploadingId] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const onboardSubmitRef = useRef(false);
  const [admissionConflict, setAdmissionConflict] = useState<DuplicateConflictInfo | null>(null);
  const navigate = useNavigate();
  const [inviteBusyId, setInviteBusyId] = useState<number | null>(null);
  const [inviteModalData, setInviteModalData] = useState<{ tenantName: string; email: string; url?: string; message: string } | null>(null);
  const [admissionIdempotencyKey, setAdmissionIdempotencyKey] = useState(() =>
    typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `adm-${Date.now()}`
  );

  const todayStr = new Date().toISOString().slice(0, 10);

  const [form, setForm] = useState({
    enquiryId: searchParams.get('enquiryId') ? Number(searchParams.get('enquiryId')) : undefined as number | undefined,
    name: searchParams.get('name') || '',
    phone: searchParams.get('phone') || '',
    email: searchParams.get('email') || '',
    occupation: 'Software Engineer',
    companyOrCollege: '',
    permanentAddress: '',
    emergencyContactName: '',
    emergencyContactPhone: '',
    idType: 'Aadhaar' as 'Aadhaar' | 'PAN' | 'Passport' | 'Driving License' | 'College ID',
    idNumberMasked: '',
    idDocumentUrl: '',
    propertyId: Number(searchParams.get('propertyId') || 0),
    bedId: Number(searchParams.get('bedId') || 0),
    joinDate: todayStr,
    monthlyRent: Number(searchParams.get('rent') || 6000),
    securityDeposit: 0,
    admissionType: (searchParams.get('mode') === 'book' ? 'BOOK_MIGRATION' : 'NEW_JOINING') as
      | 'NEW_JOINING'
      | 'BOOK_MIGRATION',
    bookBillingOption: 'PAID_THIS_MONTH' as 'PAID_THIS_MONTH' | 'DUE_THIS_MONTH' | 'START_NEXT_MONTH',
    pendingAmountThisMonth: 0,
    generateJoiningInvoice: true,
    sendWhatsappWelcome: searchParams.get('mode') !== 'book',
  });
  const [whatsappTarget, setWhatsappTarget] = useState<ManualWhatsappTarget | null>(null);

  useEffect(() => {
    const isNew = searchParams.get('new') === '1';
    const enquiryParam = searchParams.get('enquiryId') ? Number(searchParams.get('enquiryId')) : undefined;
    const nameParam = searchParams.get('name') || '';
    const phoneParam = searchParams.get('phone') || '';
    const emailParam = searchParams.get('email') || '';
    const propParam = Number(searchParams.get('propertyId') || 0);
    const bedParam = Number(searchParams.get('bedId') || 0);
    const rentParam = Number(searchParams.get('rent') || 0);
    if (isNew) {
      setWizardOpen(true);
      setStep(1);
      if (searchParams.get('mode') === 'book') {
        setForm((prev) => ({
          ...prev,
          admissionType: 'BOOK_MIGRATION',
          sendWhatsappWelcome: false,
        }));
      }
    }
    if (propParam || bedParam || rentParam || enquiryParam || nameParam || phoneParam || emailParam) {
      setForm((prev) => ({
        ...prev,
        enquiryId: enquiryParam ?? prev.enquiryId,
        name: nameParam || prev.name,
        phone: phoneParam || prev.phone,
        email: emailParam || prev.email,
        propertyId: propParam || prev.propertyId,
        bedId: bedParam || prev.bedId,
        monthlyRent: rentParam || prev.monthlyRent,
        securityDeposit: prev.securityDeposit,
      }));
    }
  }, [searchParams]);

  const [loadError, setLoadError] = useState<string | null>(null);

  const loadTenants = useCallback(async () => {
    const params = new URLSearchParams({ pageSize: '100' });
    if (statusFilter === 'HISTORICAL') {
      params.set('recordSource', 'HISTORICAL_IMPORT');
    } else if (statusFilter !== 'ALL') {
      params.set('status', statusFilter);
    }
    if (propertyFilter) params.set('propertyId', propertyFilter);
    if (dueOnly) params.set('dueOnly', 'true');
    if (search.trim()) params.set('search', search.trim());

    setLoadError(null);
    try {
      const [tRes, pRes] = await Promise.all([
        apiFetch<{ tenants: TenantRow[] }>(`/api/tenants?${params.toString()}`),
        apiFetch<{ properties: PropertyBrief[]; archivedProperties?: PropertyBrief[] }>('/api/properties'),
      ]);
      setTenants(tRes.tenants);
      setProperties(pRes.properties);
      setAllHistoricalProperties([...pRes.properties, ...(pRes.archivedProperties ?? [])]);
      if (pRes.properties.length > 0) {
        setForm((prev) => ({ ...prev, propertyId: prev.propertyId || pRes.properties[0].id }));
      }
    } catch (err: any) {
      const msg = err.message || 'Failed to load tenants';
      setLoadError(msg);
      showToast(msg, 'error');
    }
  }, [statusFilter, propertyFilter, dueOnly, search, showToast]);

  useEffect(() => {
    loadTenants();
  }, [loadTenants]);

  useEffect(() => {
    if (!wizardOpen || !form.propertyId) return;
    setBedOptions([]);
    setFloorOptions([]);
    setBedMapLoading(true);
    setBedMapError(null);
    apiFetch<{
      floors: Array<{
        id: number;
        floorNumber: number;
        name: string;
        rooms: Array<{
          roomNumber: string;
          roomType: string;
          rentPerBed: number;
          beds: Array<{
            id: number;
            bedLabel: string;
            status: string;
            effectiveRent: number;
            tenant?: { name: string } | null;
          }>;
        }>;
      }>;
    }>(
      `/api/properties/${form.propertyId}/bed-map`
    )
      .then((res) => {
        setBedMapLoading(false);
        const opts: BedOption[] = [];
        for (const f of res.floors) {
          for (const r of f.rooms) {
            for (const b of r.beds) {
              opts.push({
                id: b.id,
                bedLabel: b.bedLabel,
                roomNumber: r.roomNumber,
                roomType: r.roomType,
                effectiveRent: Number(b.effectiveRent ?? r.rentPerBed),
                roomRent: Number(r.rentPerBed),
                floorId: f.id,
                floorNumber: f.floorNumber,
                floorName: f.name || `Floor ${f.floorNumber}`,
                status: b.status,
                tenantName: b.tenant?.name ?? null,
              });
            }
          }
        }
        setBedOptions(opts);
        const availableBeds = opts.filter(isAssignableBed);
        const vacancyCounts = new Map<number, number>();
        for (const bed of availableBeds) {
          vacancyCounts.set(bed.floorId, (vacancyCounts.get(bed.floorId) ?? 0) + 1);
        }
        setFloorOptions(
          res.floors.map((floor) => ({
            id: floor.id,
            name: floor.name || `Floor ${floor.floorNumber}`,
            availableCount: vacancyCounts.get(floor.id) ?? 0,
          }))
        );
        setForm((prev) => {
          const selectedBed = availableBeds.find((bed) => bed.id === prev.bedId);
          if (selectedBed) return { ...prev, monthlyRent: selectedBed.effectiveRent };
          return prev.bedId ? { ...prev, bedId: 0 } : prev;
        });
      })
      .catch(() => {
        setBedOptions([]);
        setFloorOptions([]);
        setBedMapLoading(false);
        setBedMapError('Could not load bed availability. Please try again or choose another hostel.');
      });
  }, [wizardOpen, form.propertyId, bedMapRetryCount]);

  const bedRooms = useMemo<BedRoomGroup[]>(() => {
    const rooms = new Map<string, BedRoomGroup>();
    for (const bed of bedOptions) {
      const key = `${bed.floorId}:${bed.roomNumber}`;
      const room = rooms.get(key);
      if (room) {
        room.beds.push(bed);
      } else {
        rooms.set(key, {
          key,
          floorId: bed.floorId,
          floorName: bed.floorName,
          roomNumber: bed.roomNumber,
          roomType: bed.roomType,
          roomRent: bed.roomRent,
          beds: [bed],
        });
      }
    }
    return [...rooms.values()];
  }, [bedOptions]);

  const availableBedCount = useMemo(
    () => bedOptions.filter(isAssignableBed).length,
    [bedOptions]
  );
  const visibleBedRooms = useMemo(() => {
    const query = roomSearch.trim().toLowerCase();
    return bedRooms.filter((room) => {
      const availableCount = room.beds.filter(isAssignableBed).length;
      return (
        (selectedFloorId === 'ALL' || String(room.floorId) === selectedFloorId) &&
        (!vacantRoomsOnly || availableCount > 0) &&
        (!query || room.roomNumber.toLowerCase().includes(query))
      );
    });
  }, [bedRooms, roomSearch, selectedFloorId, vacantRoomsOnly]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || uploadingId) return;
    setUploadingId(true);
    try {
      const uploaded = await uploadFileWithProgress({
        file,
        category: 'KYC_DOCUMENT',
      });
      setForm((prev) => ({ ...prev, idDocumentUrl: uploaded.url }));
      const kb = Math.max(1, Math.round(uploaded.sizeBytes / 1024));
      showToast(`ID document securely uploaded (${kb} KB)`);
    } catch (err: any) {
      showToast(err.message || 'Document upload failed', 'error');
    } finally {
      setUploadingId(false);
    }
  };

  const admissionPreview = useMemo(
    () =>
      calculateAdmissionInvoice({
        monthlyRent: Math.max(0, Number(form.monthlyRent) || 0),
        joinDate: form.joinDate || todayStr,
        gstRatePct: organization?.gstRatePct ?? 0,
        dueDaysAfterInvoice: organization?.dueDaysAfterInvoice ?? 5,
        asOfDate: todayStr,
      }),
    [form.monthlyRent, form.joinDate, organization?.gstRatePct, organization?.dueDaysAfterInvoice, todayStr]
  );

  const handleOnboardSubmit = async () => {
    if (submitting || onboardSubmitRef.current) return;
    if (form.monthlyRent < 1000) {
      showToast('Monthly rent must be at least ₹1,000', 'error');
      return;
    }
    if (
      form.admissionType === 'BOOK_MIGRATION' &&
      form.bookBillingOption === 'DUE_THIS_MONTH' &&
      (!form.pendingAmountThisMonth || form.pendingAmountThisMonth < 1)
    ) {
      showToast('Enter pending rent due amount for this month (at least ₹1)', 'error');
      return;
    }
    const cleanPhone10 = normalizeFrontendPhone10(form.phone);
    const dupLocalTenant = tenants.find(
      (t) =>
        t.propertyId === form.propertyId &&
        (t.status === 'ACTIVE' || t.status === 'NOTICE') &&
        cleanPhone10.length >= 10 &&
        normalizeFrontendPhone10(t.phone) === cleanPhone10
    );
    if (dupLocalTenant) {
      setAdmissionConflict({
        message: `An existing student (${dupLocalTenant.name}) with phone ${cleanPhone10} was found in this hostel. Please review the existing record before creating another.`,
        code: 'DUPLICATE_STUDENT_PHONE',
        conflictRecord: {
          entityType: 'TENANT',
          id: dupLocalTenant.id,
          label: `${dupLocalTenant.name} (${cleanPhone10})`,
          viewUrl: `/dashboard/tenants/${dupLocalTenant.id}`,
          editUrl: `/dashboard/tenants/${dupLocalTenant.id}`,
          status: dupLocalTenant.status,
        },
      });
      return;
    }
    onboardSubmitRef.current = true;
    setAdmissionConflict(null);
    setSubmitting(true);
    try {
      const onboardedName = form.name;
      const { enquiryId, ...rest } = form;
      const isBookMigration = form.admissionType === 'BOOK_MIGRATION';
      const admitted = await apiFetch<{
        whatsappWelcome?: { status?: string; reason?: string; error?: string };
      }>('/api/tenants', {
        method: 'POST',
        body: JSON.stringify({
          ...rest,
          generateJoiningInvoice: !isBookMigration,
          sendWhatsappWelcome: isBookMigration ? false : form.sendWhatsappWelcome,
          idempotencyKey: admissionIdempotencyKey,
          ...(enquiryId ? { enquiryId } : {}),
        }),
      });
      const waStatus = admitted?.whatsappWelcome?.status;
      const waSuffix = isBookMigration
        ? ''
        : waStatus === 'SENT'
          ? ' WhatsApp welcome message sent.'
          : waStatus === 'QUEUED'
            ? ' WhatsApp welcome message queued.'
            : waStatus === 'FAILED'
              ? ' WhatsApp welcome delivery failed (can retry from profile).'
              : form.sendWhatsappWelcome && admitted?.whatsappWelcome?.reason
                ? ` WhatsApp welcome skipped (${admitted.whatsappWelcome.reason}).`
                : '';
      const successMsg = isBookMigration
        ? form.bookBillingOption === 'PAID_THIS_MONTH'
          ? `${onboardedName} added! Current month marked Paid (₹0 due); auto-bills from next month.`
          : form.bookBillingOption === 'DUE_THIS_MONTH'
            ? `${onboardedName} added! Pending balance ₹${form.pendingAmountThisMonth.toLocaleString('en-IN')} saved (no WhatsApp alert sent).`
            : `${onboardedName} added! Bed marked Occupied; automatic billing starts next month.`
        : `${onboardedName} admitted! Rent invoice created as Unpaid.${waSuffix}`;
      showToast(successMsg);
      setWizardOpen(false);
      setStep(1);
      setSearch('');
      setStatusFilter('ALL');
      setPropertyFilter('');
      setDueOnly(false);
      setSearchParams({});
      const nextKey =
        typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `adm-${Date.now()}`;
      setAdmissionIdempotencyKey(nextKey);
      const resetToday = new Date().toISOString().slice(0, 10);
      setForm({
        enquiryId: undefined,
        name: '',
        phone: '',
        email: '',
        occupation: 'Software Engineer',
        companyOrCollege: '',
        permanentAddress: '',
        emergencyContactName: '',
        emergencyContactPhone: '',
        idType: 'Aadhaar',
        idNumberMasked: '',
        idDocumentUrl: '',
        propertyId: properties[0]?.id || 0,
        bedId: 0,
        joinDate: resetToday,
        monthlyRent: 6000,
        securityDeposit: 0,
        admissionType: 'NEW_JOINING',
        bookBillingOption: 'PAID_THIS_MONTH',
        pendingAmountThisMonth: 0,
        generateJoiningInvoice: true,
        sendWhatsappWelcome: true,
      });
      const fresh = await apiFetch<{ tenants: TenantRow[] }>('/api/tenants?pageSize=100');
      setTenants(fresh.tenants);
    } catch (err: any) {
      const conflict = parseDuplicateConflict(err);
      if (conflict) {
        setAdmissionConflict(conflict);
      } else {
        showToast(err.message || 'Onboarding failed — check required fields', 'error');
      }
    } finally {
      onboardSubmitRef.current = false;
      setSubmitting(false);
    }
  };

  const handleDownloadCsv = async () => {
    setExportingCsv(true);
    try {
      const params = new URLSearchParams({ pageSize: '100' });
      if (statusFilter !== 'ALL') params.set('status', statusFilter);
      if (propertyFilter) params.set('propertyId', propertyFilter);
      if (dueOnly) params.set('dueOnly', 'true');
      if (search.trim()) params.set('search', search.trim());

      const exported: TenantRow[] = [];
      let total = 0;
      let page = 1;
      do {
        params.set('page', String(page));
        const result = await apiFetch<{
          tenants: TenantRow[];
          total: number;
          pageSize: number;
        }>(`/api/tenants?${params.toString()}`);
        exported.push(...result.tenants);
        total = result.total;
        page += 1;
      } while (exported.length < total);

      if (exported.length === 0) {
        showToast('No matching tenants to export', 'info');
        return;
      }

      const csv = buildTenantsCsv(exported);
      const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = getTenantsCsvFilename();
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      showToast(`Exported ${exported.length} tenant${exported.length === 1 ? '' : 's'} to CSV`);
    } catch (error: any) {
      showToast(error.message || 'Could not export tenant records.', 'error');
    } finally {
      setExportingCsv(false);
    }
  };

  const handleIssueStudentInvite = useCallback(async (tenant: TenantRow) => {
    setInviteBusyId(tenant.id);
    try {
      const res = await apiFetch<{ message?: string; invitationUrl?: string }>(
        `/api/invitations/tenants/${tenant.id}`,
        { method: 'POST' }
      );
      setInviteModalData({
        tenantName: tenant.name,
        email: tenant.email || '',
        url: res.invitationUrl,
        message: res.message || 'Student portal invitation issued.',
      });
      showToast(res.message || 'Invitation issued');
    } catch (err: any) {
      showToast(err.message || 'Could not generate invite link', 'error');
    } finally {
      setInviteBusyId(null);
    }
  }, [showToast]);

  const columns = useMemo<ColumnDef<TenantRow>[]>(
    () => [
      {
        accessorKey: 'name',
        header: 'Resident',
        cell: ({ row }) => (
          <div>
            <Link
              to={`/dashboard/tenants/${row.original.id}`}
              className="font-semibold text-slate-900 hover:text-[#065F46] dark:text-white dark:hover:text-teal-400"
            >
              {row.original.name}
            </Link>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {row.original.phone ? formatIndianPhone(row.original.phone) : row.original.email || 'No contact'} ·{' '}
              {row.original.companyOrCollege || row.original.occupation} ·{' '}
              {formatAccountLinkStatus(row.original.accountLinkStatus)}
            </p>
          </div>
        ),
      },
      {
        accessorKey: 'bedLabel',
        header: 'Hostel / Room & Bed',
        cell: ({ row }) => {
          const isHist = row.original.recordSource === 'HISTORICAL_IMPORT';
          return (
            <div>
              <p className="font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                {row.original.roomNumber
                  ? `Room ${row.original.roomNumber} · Bed ${row.original.bedLabel}`
                  : isHist
                    ? row.original.historicalBedLabel || 'Historical Stay'
                    : `Bed ${row.original.bedLabel}`}
                {isHist ? ' (Ref)' : ''}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {row.original.propertyName}
                {row.original.propertyRecordStatus === 'ARCHIVED' ? ' (Archived)' : ''}
              </p>
            </div>
          );
        },
      },
      {
        accessorKey: 'monthlyRent',
        header: 'Monthly Rent',
        cell: ({ row }) => (
          <span className="font-mono text-sm font-medium tabular-nums">
            {row.original.monthlyRent !== null && row.original.monthlyRent !== undefined
              ? formatINR(row.original.monthlyRent)
              : 'Not recorded'}
          </span>
        ),
      },
      {
        accessorKey: 'balanceDue',
        header: 'Due Balance',
        cell: ({ row }) => {
          const { balanceDue, invoiceCount, rentStatus } = row.original;
          const noInvoiceYet = invoiceCount === 0 || rentStatus === 'NO_INVOICE';
          if (balanceDue > 0) {
            return (
              <div>
                <span className="font-mono text-sm font-semibold tabular-nums text-red-600 dark:text-red-400">
                  {formatINR(balanceDue)}
                </span>
                {rentStatus && (
                  <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                    {formatInvoiceStatus(rentStatus)}
                  </p>
                )}
              </div>
            );
          }
          if (noInvoiceYet) {
            return <span className="font-mono text-xs font-semibold text-amber-700 dark:text-amber-400">Unpaid</span>;
          }
          return <span className="font-mono text-sm font-semibold text-emerald-700 dark:text-emerald-400">Paid</span>;
        },
      },
      {
        accessorKey: 'status',
        header: 'Status',
        cell: ({ row }) => (
          <div className="flex flex-col items-start gap-1">
            <span
              className={`text-xs font-semibold ${
                row.original.status === 'ACTIVE'
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : row.original.status === 'NOTICE'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {formatTenantStatus(row.original.status)}
            </span>
            {row.original.recordSource === 'HISTORICAL_IMPORT' && (
              <span className="inline-flex rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                Previous Stay
              </span>
            )}
          </div>
        ),
      },
      {
        accessorKey: 'joinDate',
        header: 'Joined',
        cell: ({ row }) => <span className="text-xs tabular-nums">{formatDateIN(row.original.joinDate)}</span>,
      },
      {
        id: 'actions',
        header: 'Actions',
        cell: ({ row }) => {
          const t = row.original;
          const canInvite =
            row.original.recordSource !== 'HISTORICAL_IMPORT' &&
            (isOwner || user?.role === 'MANAGER') &&
            !t.userId &&
            Boolean(t.email) &&
            (t.status === 'ACTIVE' || t.status === 'NOTICE');
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              <Link
                to={`/dashboard/tenants/${t.id}?edit=1`}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Pencil className="h-3 w-3" />
                <span>Edit</span>
              </Link>
              {canInvite && (
                <button
                  type="button"
                  disabled={inviteBusyId === t.id}
                  onClick={() => void handleIssueStudentInvite(t)}
                  className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-[#065F46] hover:bg-emerald-500/15 disabled:opacity-50 dark:border-emerald-400/30 dark:bg-emerald-500/10 dark:text-emerald-400"
                >
                  <Link2 className="h-3 w-3" />
                  <span>{inviteBusyId === t.id ? 'Creating...' : 'Invite Link'}</span>
                </button>
              )}
              {row.original.recordSource !== 'HISTORICAL_IMPORT' &&
                (isOwner || user?.role === 'MANAGER') &&
                t.status !== 'LEFT' && (
                  <button
                    type="button"
                    onClick={() =>
                      setWhatsappTarget({
                        tenantId: t.id,
                        tenantName: t.name,
                        phone: t.phone,
                        balanceDue: t.balanceDue,
                        paidAmount: t.paidTotal,
                        whatsappOptedOut: Boolean(t.whatsappNotificationOptOutAt),
                        defaultType: t.balanceDue > 0 ? 'RENT_REMINDER' : 'TENANT_ADMISSION',
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/5"
                  >
                    <MessageCircle className="h-3 w-3 text-[#065F46] dark:text-emerald-400" />
                    <span>WhatsApp</span>
                  </button>
                )}
            </div>
          );
        },
      },
    ],
    [handleIssueStudentInvite, inviteBusyId, isOwner, user?.role]
  );

  return (
    <DashboardLayout
      title={tHeading('heading.pageStudents')}
      breadcrumb="Home / Students"
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleDownloadCsv()}
            disabled={exportingCsv || tenants.length === 0}
            className="pg-btn-secondary min-h-[44px] px-3.5 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{exportingCsv ? 'Preparing CSV...' : 'Download CSV'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setAdmissionIdempotencyKey(
                typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `adm-${Date.now()}`
              );
              setStep(1);
              setWizardOpen(true);
            }}
            className="pg-btn-primary min-h-[44px] px-3.5 py-2 text-xs whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add Student</span>
          </button>
        </div>
      }
    >
      <p className="mb-4 hidden text-sm text-slate-600 sm:block dark:text-slate-400">
        Manage all students staying in your hostels.
      </p>

      {loadError && (
        <div className="mb-4">
          <ErrorRetryCard
            title="Could not load student records"
            message={loadError}
            onRetry={() => void loadTenants()}
          />
        </div>
      )}

      <DataTable
        data={tenants}
        columns={columns}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by name, mobile, room, or bed..."
        emptyTitle="No matching students"
        emptyDescription="Try clearing your search or filters, or add a new student."
        renderMobileCard={(t) => (
          <div className="space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <Link
                  to={`/dashboard/tenants/${t.id}`}
                  className="font-semibold text-slate-900 hover:text-[#065F46] dark:text-white dark:hover:text-emerald-400"
                >
                  {formatTitleCase(t.name)}
                </Link>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  {t.phone ? formatIndianPhone(t.phone) : t.email || 'No contact'} ·{' '}
                  {t.companyOrCollege || t.occupation} · {formatAccountLinkStatus(t.accountLinkStatus)}
                </p>
              </div>
              <span
                className={`shrink-0 text-xs font-semibold ${
                  t.status === 'ACTIVE'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : t.status === 'NOTICE'
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {formatTenantStatus(t.status)}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs">
              <div>
                <p className="text-slate-500 dark:text-slate-400">Hostel &amp; Bed</p>
                <p className="mt-0.5 font-medium text-slate-800 dark:text-slate-200">
                  {t.propertyName} ·{' '}
                  <span className="font-mono">
                    {t.roomNumber ? `Room ${t.roomNumber} (${t.bedLabel})` : `Bed ${t.bedLabel}`}
                  </span>
                </p>
              </div>
              <div className="text-right">
                <p className="text-slate-500 dark:text-slate-400">Monthly Rent</p>
                <p className="mt-0.5 font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                  {t.monthlyRent !== null && t.monthlyRent !== undefined ? formatINR(t.monthlyRent) : 'Not recorded'}
                </p>
              </div>
            </div>

            <div className="flex flex-col gap-2.5 border-t border-slate-100 pt-3 text-xs dark:border-slate-800">
              <div className="tabular-nums">
                <span className="text-slate-500 dark:text-slate-400">Due: </span>
                <span
                  className={`font-mono font-semibold ${
                    t.balanceDue > 0
                      ? 'text-red-600 dark:text-red-400'
                      : t.invoiceCount === 0 || t.rentStatus === 'NO_INVOICE'
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                >
                  {t.balanceDue > 0
                    ? `${formatINR(t.balanceDue)}${t.rentStatus ? ` (${formatInvoiceStatus(t.rentStatus)})` : ''}`
                    : t.invoiceCount === 0 || t.rentStatus === 'NO_INVOICE'
                      ? 'Unpaid'
                      : 'Paid'}
                </span>
                <span className="ml-2 text-slate-400">· Joined {formatDateIN(t.joinDate)}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  to={`/dashboard/tenants/${t.id}?edit=1`}
                  className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 active:scale-95 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  Edit
                </Link>
                {(isOwner || user?.role === 'MANAGER') && t.recordSource !== 'HISTORICAL_IMPORT' && !t.userId && (t.status === 'ACTIVE' || t.status === 'NOTICE') && (
                  <button
                    type="button"
                    disabled={inviteBusyId === t.id}
                    onClick={() => void handleIssueStudentInvite(t)}
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-700 active:scale-95 whitespace-nowrap disabled:opacity-50 dark:text-emerald-400"
                  >
                    {inviteBusyId === t.id ? 'Inviting...' : 'Invite Link'}
                  </button>
                )}
                {(isOwner || user?.role === 'MANAGER') && t.recordSource !== 'HISTORICAL_IMPORT' && t.status !== 'LEFT' && (
                  <button
                    type="button"
                    onClick={() =>
                      setWhatsappTarget({
                        tenantId: t.id,
                        tenantName: t.name,
                        phone: t.phone,
                        balanceDue: t.balanceDue,
                        paidAmount: t.paidTotal,
                        whatsappOptedOut: Boolean(t.whatsappNotificationOptOutAt),
                        defaultType: t.balanceDue > 0 ? 'RENT_REMINDER' : 'TENANT_ADMISSION',
                      })
                    }
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-[#065F46] active:scale-95 whitespace-nowrap dark:border-slate-700 dark:text-emerald-400"
                  >
                    WhatsApp
                  </button>
                )}
                <Link
                  to={`/dashboard/tenants/${t.id}`}
                  className="inline-flex min-h-[44px] items-center rounded-xl bg-emerald-500/12 px-3.5 py-1.5 text-xs font-semibold text-[#065F46] active:scale-95 whitespace-nowrap dark:text-emerald-400"
                >
                  Profile
                </Link>
              </div>
            </div>
          </div>
        )}
        toolbarExtra={
          <>
            <span className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs font-medium text-slate-700 tabular-nums dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300">
              Total Students: <strong className="font-mono">{tenants.length}</strong>
            </span>
            <Select
              aria-label="Filter by hostel"
              value={propertyFilter}
              onChange={(e) => setPropertyFilter(e.target.value)}
              className="min-h-[40px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="">All Hostels</option>
              {allHistoricalProperties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}{p.recordStatus === 'ARCHIVED' ? ' (Archived)' : ''}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="min-h-[40px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE">Active</option>
              <option value="NOTICE">On Notice</option>
              <option value="LEFT">Moved Out</option>
              <option value="HISTORICAL">Previous Stays (Historical)</option>
            </Select>
            <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl px-1.5 text-xs font-medium text-slate-700 dark:text-slate-300">
              <input
                type="checkbox"
                checked={dueOnly}
                onChange={(e) => setDueOnly(e.target.checked)}
                className="h-4 w-4 accent-[#065F46]"
              />
              <span>With Dues Only</span>
            </label>
          </>
        }
      />

      {/* Multi-step Add Tenant Onboarding Wizard */}
      {wizardOpen && (
        <AccessibleModal
          open
          busy={submitting}
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-md md:items-center md:p-4"
          onClose={() => {
            setWizardOpen(false);
            setSearchParams({});
          }}
          ariaLabel="Onboard New Tenant"
        >
          <div className="pg-modal-panel mx-0 flex h-[100dvh] w-full max-w-full flex-col overflow-x-hidden rounded-none border-0 bg-white shadow-2xl md:h-auto md:max-h-[90dvh] md:max-w-xl md:rounded-2xl md:border md:border-slate-200 dark:bg-[#0B1220] dark:md:border-white/10">
            <div className="shrink-0 border-b border-slate-200 px-4 pb-3.5 pt-4 md:px-6 md:pb-4 md:pt-5 dark:border-white/10">
              <div className="flex items-center justify-between gap-3">
                <h3 className="min-w-0 font-display text-lg font-semibold text-slate-900 dark:text-white">
                  {form.admissionType === 'BOOK_MIGRATION'
                    ? isTe
                      ? 'ఇప్పటికే ఉంటున్న విద్యార్థి (రిజిస్టర్ నుండి)'
                      : 'Add Staying Student (Book Migration)'
                    : isTe
                      ? 'కొత్త విద్యార్థిని చేర్చండి'
                      : 'Onboard New Tenant'}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setWizardOpen(false);
                    setSearchParams({});
                  }}
                  aria-label="Close onboarding wizard"
                  className="inline-flex h-10 w-10 min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <p className="mt-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                Step {step} of 4 · {step === 1 ? 'Personal Details' : step === 2 ? 'KYC & Emergency Contact (Optional)' : step === 3 ? 'Bed Assignment' : form.admissionType === 'BOOK_MIGRATION' ? 'Rent & This Month Status' : 'Rent & Deposit'}
              </p>
              <div
                role="progressbar"
                aria-label="Onboarding step progress"
                aria-valuemin={1}
                aria-valuemax={4}
                aria-valuenow={step}
                className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-800"
              >
                <div
                  className="h-full rounded-full bg-[#065F46] transition-[width] duration-200 dark:bg-emerald-500"
                  style={{ width: `${(step / 4) * 100}%` }}
                />
              </div>
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden overscroll-contain px-4 py-4 md:px-6">
            {step === 1 && (
              <div className="space-y-4">
                <div
                  role="group"
                  aria-label="Student admission mode"
                  className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                >
                  <button
                    type="button"
                    aria-pressed={form.admissionType === 'NEW_JOINING'}
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        admissionType: 'NEW_JOINING',
                        generateJoiningInvoice: true,
                        sendWhatsappWelcome: true,
                      }))
                    }
                    className={`flex min-h-[48px] flex-col items-start justify-center rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                      form.admissionType === 'NEW_JOINING'
                        ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:bg-emerald-500/15 dark:text-emerald-300'
                        : 'border-slate-200 bg-slate-50/80 text-slate-700 hover:border-emerald-500/40 dark:border-slate-700/80 dark:bg-[#050A14] dark:text-slate-200'
                    }`}
                  >
                    <span className="text-xs font-bold">
                      {isTe ? 'కొత్త చేరిక (New Joining)' : 'New Joining'}
                    </span>
                    <span className="mt-0.5 text-[11px] opacity-85">
                      {isTe ? 'ఈ రోజే కొత్తగా చేరుతున్న విద్యార్థి' : 'Checking in now with joining invoice'}
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={form.admissionType === 'BOOK_MIGRATION'}
                    onClick={() =>
                      setForm((prev) => ({
                        ...prev,
                        admissionType: 'BOOK_MIGRATION',
                        generateJoiningInvoice: false,
                        sendWhatsappWelcome: false,
                      }))
                    }
                    className={`flex min-h-[48px] flex-col items-start justify-center rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                      form.admissionType === 'BOOK_MIGRATION'
                        ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:bg-emerald-500/15 dark:text-emerald-300'
                        : 'border-slate-200 bg-slate-50/80 text-slate-700 hover:border-emerald-500/40 dark:border-slate-700/80 dark:bg-[#050A14] dark:text-slate-200'
                    }`}
                  >
                    <span className="text-xs font-bold">
                      {isTe ? 'ఇప్పటికే ఉంటున్నారు (బుక్ నుండి)' : 'Already Staying (From Book)'}
                    </span>
                    <span className="mt-0.5 text-[11px] opacity-85">
                      {isTe ? 'డబుల్ బిల్ లేకుండా పుస్తకం నుండి మార్పు' : 'Book migration without double-billing'}
                    </span>
                  </button>
                </div>

                {form.admissionType === 'BOOK_MIGRATION' && (
                  <div className="w-full min-w-0 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs leading-relaxed text-[#065F46] dark:border-emerald-400/30 dark:text-emerald-300">
                    <span>
                      {isTe
                        ? 'పూర్తి రిజిస్టర్‌ను ఒకేసారి జోడించాలా? '
                        : 'Moving an entire register at once? '}
                    </span>
                    <Link
                      to={
                        form.propertyId > 0
                          ? `/dashboard/properties/${form.propertyId}/logbook`
                          : '/dashboard/properties'
                      }
                      className="font-bold underline"
                    >
                      {isTe ? 'Existing Hostel Setup తెరవండి →' : 'Open Existing Hostel Setup →'}
                    </Link>
                  </div>
                )}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="min-w-0 md:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Full Name *</label>
                  <input
                    required
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                    placeholder="Resident full name"
                    className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div className="w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-600 md:col-span-2 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                  Mobile number is required for resident records. Student login account linking is optional.
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Mobile Number *</label>
                  <input
                    type="tel"
                    inputMode="tel"
                    required
                    value={form.phone}
                    onChange={(e) => setForm({ ...form, phone: e.target.value })}
                    placeholder="+91 98765 43210"
                    className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Email Address</label>
                  <input
                    type="email"
                    inputMode="email"
                    value={form.email}
                    onChange={(e) => setForm({ ...form, email: e.target.value })}
                    placeholder="resident@company.com"
                    className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Occupation</label>
                  <input
                    value={form.occupation}
                    onChange={(e) => setForm({ ...form, occupation: e.target.value })}
                    className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Company / College</label>
                  <input
                    value={form.companyOrCollege}
                    onChange={(e) => setForm({ ...form, companyOrCollege: e.target.value })}
                    placeholder="e.g., Infosys / Christ Univ"
                    className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>
              </div>
            )}

            {step === 2 && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="w-full min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs leading-relaxed text-slate-600 md:col-span-2 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                  All fields in this step are optional. The resident can also add or update ID verification, permanent address, and emergency contacts anytime from their Tenant Portal profile.
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">ID Document Type (Optional)</label>
                  <Select
                    value={form.idType}
                    onChange={(e) => setForm({ ...form, idType: e.target.value as any })}
                    className="mt-1.5 min-h-[44px] w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-base text-slate-900 md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    <option value="Aadhaar">Aadhaar Card</option>
                    <option value="PAN">PAN Card</option>
                    <option value="Passport">Passport</option>
                    <option value="Driving License">Driving License</option>
                    <option value="College ID">College ID</option>
                  </Select>
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Masked ID Number (Optional)</label>
                  <input
                    value={form.idNumberMasked}
                    onChange={(e) => setForm({ ...form, idNumberMasked: e.target.value })}
                    placeholder={form.idType === 'Aadhaar' ? 'XXXX-XXXX-4512' : 'Optional ID reference'}
                    className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                {form.idType === 'Aadhaar' && (
                  <div className="w-full min-w-0 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900 md:col-span-2 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                    UIDAI Compliance: If entering Aadhaar, upload a <strong>Masked Aadhaar</strong> and enter only <span className="font-mono">XXXX-XXXX-1234</span>. Full 12-digit Aadhaar numbers are rejected.
                  </div>
                )}
                <div className="min-w-0 md:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Upload ID Scan (Optional, max 5 MB)</label>
                  <div className="mt-1.5 flex flex-wrap items-center gap-3">
                    <label className={`inline-flex min-h-[44px] items-center gap-2 rounded-xl border border-slate-200 px-3.5 py-2 text-xs font-medium dark:border-slate-700 ${uploadingId ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800'}`}>
                      <Upload className="h-3.5 w-3.5" />
                      <span>{uploadingId ? 'Uploading...' : 'Choose Image / PDF'}</span>
                      <input type="file" accept="image/*,application/pdf" disabled={uploadingId} className="hidden" onChange={handleFileUpload} />
                    </label>
                    {form.idDocumentUrl && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#065F46] dark:text-emerald-400">
                        <Check className="h-3.5 w-3.5" /> Document attached
                      </span>
                    )}
                  </div>
                </div>
                <div className="min-w-0 md:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Permanent Address (Optional)</label>
                  <input
                    value={form.permanentAddress}
                    onChange={(e) => setForm({ ...form, permanentAddress: e.target.value })}
                    placeholder="Home address with city & state"
                    className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Emergency Contact Name (Optional)</label>
                  <input
                    value={form.emergencyContactName}
                    onChange={(e) => setForm({ ...form, emergencyContactName: e.target.value })}
                    placeholder="Parent / Guardian name"
                    className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Emergency Contact Phone (Optional)</label>
                  <input
                    type="tel"
                    inputMode="tel"
                    value={form.emergencyContactPhone}
                    onChange={(e) => setForm({ ...form, emergencyContactPhone: e.target.value })}
                    placeholder="+91 98765 43210"
                    className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-4">
                <div>
                  <label className="block text-xs font-medium">Select Property</label>
                  <Select
                    value={form.propertyId}
                    onChange={(e) => {
                      setForm((prev) => ({ ...prev, propertyId: Number(e.target.value), bedId: 0 }));
                      setSelectedFloorId('ALL');
                      setRoomSearch('');
                    }}
                    className="mt-1 min-h-[44px] w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {properties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                  {(() => {
                    const selectedProp = properties.find((p) => p.id === form.propertyId);
                    if (selectedProp && selectedProp.automationEnabled === false) {
                      return (
                        <div className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
                          {isOwner ? (
                            <>
                              Logbook setup is incomplete for this property. Complete{' '}
                              <Link to={`/dashboard/properties/${selectedProp.id}/logbook`} className="font-semibold underline">
                                Logbook Setup
                              </Link>{' '}
                              before admitting residents.
                            </>
                          ) : (
                            <span>Logbook setup is incomplete for this property. Ask your hostel owner to activate it from Properties.</span>
                          )}
                        </div>
                      );
                    }
                    return null;
                  })()}
                </div>
                <div>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <label className="block text-xs font-medium">Choose a floor, room, and vacant bed</label>
                    <span className="shrink-0 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                      {availableBedCount} vacant
                    </span>
                  </div>

                  {bedMapLoading ? (
                    <p role="status" className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                      Loading rooms and beds...
                    </p>
                  ) : bedMapError ? (
                    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300">
                      <span>{bedMapError}</span>
                      <button
                        type="button"
                        onClick={() => setBedMapRetryCount((count) => count + 1)}
                        className="min-h-[40px] rounded-lg border border-rose-300 px-3 text-xs font-semibold hover:bg-rose-100 dark:border-rose-800 dark:hover:bg-rose-950"
                      >
                        Retry
                      </button>
                    </div>
                  ) : availableBedCount === 0 ? (
                    <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                      No vacant beds in this hostel yet. Add beds or choose another hostel.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      <div className="flex gap-2 overflow-x-auto pb-1">
                        <button
                          type="button"
                          aria-pressed={selectedFloorId === 'ALL'}
                          onClick={() => setSelectedFloorId('ALL')}
                          className={`min-h-[40px] shrink-0 rounded-full border px-3 text-xs font-semibold transition-colors ${
                            selectedFloorId === 'ALL'
                              ? 'border-emerald-600 bg-emerald-600 text-white'
                              : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-500 dark:border-slate-700 dark:bg-[#09121B] dark:text-slate-200'
                          }`}
                        >
                          All Floors ({availableBedCount})
                        </button>
                        {floorOptions.map((floor) => (
                          <button
                            key={floor.id}
                            type="button"
                            aria-pressed={selectedFloorId === String(floor.id)}
                            disabled={floor.availableCount === 0}
                            onClick={() => setSelectedFloorId(String(floor.id))}
                            className={`min-h-[40px] shrink-0 rounded-full border px-3 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                              selectedFloorId === String(floor.id)
                                ? 'border-emerald-600 bg-emerald-600 text-white'
                                : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-500 dark:border-slate-700 dark:bg-[#09121B] dark:text-slate-200'
                            }`}
                          >
                            {floor.name} ({floor.availableCount})
                          </button>
                        ))}
                      </div>

                      <div className="flex flex-col gap-2 sm:flex-row">
                        <div className="relative min-w-0 flex-1">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
                          <input
                            type="search"
                            value={roomSearch}
                            onChange={(e) => setRoomSearch(e.target.value)}
                            placeholder="Search room number, e.g., 101..."
                            aria-label="Search room number"
                            className="h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white pl-9 pr-3.5 text-base text-slate-900 placeholder:text-slate-500 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-emerald-600/20 md:text-sm dark:border-slate-700 dark:bg-[#09121B] dark:text-slate-100 dark:placeholder:text-slate-400"
                          />
                        </div>
                        <label className="inline-flex min-h-[44px] shrink-0 items-center gap-2 rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300">
                          <input
                            type="checkbox"
                            checked={vacantRoomsOnly}
                            onChange={(e) => setVacantRoomsOnly(e.target.checked)}
                            className="accent-emerald-600"
                          />
                          Vacant rooms only
                        </label>
                      </div>

                      <div className="space-y-2.5">
                        {visibleBedRooms.length === 0 ? (
                          <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
                            No rooms match that search. Try another room number or floor.
                          </p>
                        ) : (
                          visibleBedRooms.map((room) => {
                            const vacantCount = room.beds.filter(isAssignableBed).length;
                            return (
                              <section
                                key={room.key}
                                aria-label={`Room ${room.roomNumber}`}
                                className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-[#0B1721]"
                              >
                                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                                  <h4 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                                    Room {room.roomNumber}
                                    <span className="mx-1 text-slate-400">·</span>
                                    {room.roomType}
                                    <span className="mx-1 text-slate-400">·</span>
                                    {formatINR(room.roomRent)}/mo
                                  </h4>
                                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 dark:border-emerald-900/60 dark:bg-emerald-950/40 dark:text-emerald-300">
                                    {vacantCount} Vacant
                                  </span>
                                </div>
                                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                  {room.beds.map((bed) => {
                                    const assignable = isAssignableBed(bed);
                                    const selected = form.bedId === bed.id;
                                    const bedLabel = formatBedLabel(bed.bedLabel);
                                    const statusText = bed.tenantName
                                      ? 'Occupied'
                                      : bed.status === 'MAINTENANCE'
                                        ? 'Maintenance'
                                        : bed.status === 'RESERVED'
                                          ? 'Reserved'
                                          : bed.status === 'OCCUPIED'
                                            ? 'Occupied'
                                            : bed.status;
                                    return (
                                      <button
                                        key={bed.id}
                                        type="button"
                                        disabled={!assignable}
                                        aria-pressed={selected}
                                        aria-label={
                                          assignable
                                            ? `${bedLabel}, vacant, ${formatINR(bed.effectiveRent)} per month`
                                            : `${bedLabel}, ${statusText}${bed.tenantName ? `, tenant ${formatTitleCase(bed.tenantName)}` : ''}`
                                        }
                                        onClick={() => {
                                          setForm((prev) => ({
                                            ...prev,
                                            bedId: bed.id,
                                            monthlyRent: bed.effectiveRent,
                                          }));
                                        }}
                                        className={`flex min-h-[54px] items-center justify-between gap-1 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                                          selected
                                            ? 'border-emerald-600 bg-emerald-600 font-semibold text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-slate-950'
                                            : assignable
                                              ? 'border-slate-300 bg-white text-slate-800 hover:border-emerald-500 hover:bg-emerald-50/60 dark:border-slate-700 dark:bg-[#09121B] dark:text-slate-200 dark:hover:border-emerald-500 dark:hover:bg-emerald-950/30'
                                              : 'cursor-not-allowed border-slate-200 bg-slate-100 text-slate-500 dark:border-slate-800 dark:bg-slate-800/60 dark:text-slate-400'
                                        }`}
                                      >
                                        <span className="min-w-0">
                                          <span className="block truncate text-xs font-semibold">
                                            {bedLabel}{assignable ? '' : ` · ${statusText}`}
                                          </span>
                                          <span className={`mt-0.5 block text-[10px] ${selected ? 'text-white/80 dark:text-slate-900/75' : ''}`}>
                                            {assignable ? `${formatINR(bed.effectiveRent)}/mo` : bed.tenantName ? formatTitleCase(bed.tenantName) : 'Not available'}
                                          </span>
                                        </span>
                                        {selected ? <Check className="h-4 w-4 shrink-0" /> : null}
                                      </button>
                                    );
                                  })}
                                </div>
                              </section>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {step === 4 && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div className="min-w-0">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Move-In Date *</label>
                    <input type="date" value={form.joinDate} onChange={(e) => setForm({ ...form, joinDate: e.target.value })} className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100" />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Monthly Rent (₹) *</label>
                    <input type="number" inputMode="numeric" min={1000} value={form.monthlyRent} onChange={(e) => setForm({ ...form, monthlyRent: Number(e.target.value) })} className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100" />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Security Deposit (₹)</label>
                    <input type="number" inputMode="numeric" min={0} value={form.securityDeposit} onChange={(e) => setForm({ ...form, securityDeposit: Number(e.target.value) })} className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100" />
                  </div>
                </div>

                {form.admissionType === 'BOOK_MIGRATION' ? (
                  <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
                    <div>
                      <p className="text-xs font-bold text-slate-900 dark:text-white">
                        {isTe ? 'ఈ నెల అద్దె స్థితి (పుస్తకం ప్రకారం)' : 'How should this month be billed?'}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {isTe
                          ? 'రాబోయే నెల నుండి ఆటోమేటిక్ బిల్లింగ్ కొనసాగుతుంది.'
                          : 'Next month onwards will auto-bill normally without double-charging this month.'}
                      </p>
                    </div>

                    <div role="radiogroup" aria-label="Book migration billing status" className="space-y-2.5">
                      {(
                        [
                          {
                            id: 'PAID_THIS_MONTH',
                            title: isTe ? 'ఈ నెల అద్దె చెల్లించారు' : 'Paid for this month',
                            desc: isTe
                              ? 'ఈ నెల paid గా నమోదు చేసి ₹0 బాకీ ఉంచుతుంది; వచ్చే నెల నుండి బిల్ మొదలవుతుంది.'
                              : 'Marks this month paid (₹0 due) and auto-bills starting next month.',
                          },
                          {
                            id: 'DUE_THIS_MONTH',
                            title: isTe ? 'ఈ నెల బాకీ / పెండింగ్ ఉంది' : 'Due / Pending this month',
                            desc: isTe
                              ? 'మీరు ఇచ్చిన బాకీ మొత్తానికి ఒక్క బిల్లు మాత్రమే క్రియేట్ అవుతుంది (WhatsApp అలర్ట్ పంపబడదు).'
                              : 'Creates one pending bill for the due amount (no WhatsApp/email alerts sent now); auto-bills next month.',
                          },
                          {
                            id: 'START_NEXT_MONTH',
                            title: isTe ? 'వచ్చే నెల నుండి బిల్లింగ్ ప్రారంభించండి' : 'Start billing next month',
                            desc: isTe
                              ? 'ఇప్పుడే బెడ్ కేటాయించి ఈ నెల బిల్ వదిలేస్తుంది; వచ్చే నెల నుండి బిల్లింగ్ మొదలవుతుంది.'
                              : 'Marks the bed occupied now, skips current-month billing, and starts normal cycle next month.',
                          },
                        ] as const
                      ).map((opt) => {
                        const active = form.bookBillingOption === opt.id;
                        return (
                          <label
                            key={opt.id}
                            className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors ${
                              active
                                ? 'border-[#065F46] bg-emerald-500/10 dark:border-emerald-400 dark:bg-emerald-500/12'
                                : 'border-slate-200 bg-white hover:border-emerald-500/40 dark:border-slate-800 dark:bg-[#0B1220]'
                            }`}
                          >
                            <input
                              type="radio"
                              name="bookBillingOption"
                              value={opt.id}
                              checked={active}
                              onChange={() =>
                                setForm((prev) => ({
                                  ...prev,
                                  bookBillingOption: opt.id,
                                  pendingAmountThisMonth:
                                    opt.id === 'DUE_THIS_MONTH' && prev.pendingAmountThisMonth <= 0
                                      ? prev.monthlyRent
                                      : prev.pendingAmountThisMonth,
                                }))
                              }
                              className="mt-0.5 h-4 w-4 accent-[#065F46]"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block text-xs font-semibold text-slate-900 dark:text-white">
                                {opt.title}
                              </span>
                              <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-600 dark:text-slate-300">
                                {opt.desc}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>

                    {form.bookBillingOption === 'DUE_THIS_MONTH' && (
                      <div className="min-w-0 pt-1">
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          {isTe ? 'ఈ నెల బాకీ మొత్తం (₹) *' : 'Pending Amount This Month (₹) *'}
                        </label>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={1}
                          value={form.pendingAmountThisMonth || ''}
                          onChange={(e) =>
                            setForm({ ...form, pendingAmountThisMonth: Math.max(0, Number(e.target.value) || 0) })
                          }
                          placeholder={String(form.monthlyRent)}
                          className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-[#050A14] dark:text-slate-100"
                        />
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs dark:border-slate-800 dark:bg-slate-950">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-700 dark:text-slate-200">Joining Rent Invoice ({admissionPreview.isProRata ? `Pro-rata ${admissionPreview.billableDays}/${admissionPreview.totalDaysInMonth} days` : 'Full month'})</span>
                        <span className="font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">{formatINR(admissionPreview.amount)}</span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">Due date: {formatDateIN(admissionPreview.dueDate)}{admissionPreview.gstRatePct > 0 ? ` · Includes ${admissionPreview.gstRatePct}% GST` : ''}</p>
                      <p className="mt-3 rounded-md bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/30 dark:text-amber-100">Admission creates an unpaid invoice. Record rent separately after admission so the payment can be reviewed and approved.</p>
                      <div className="mt-3 flex items-center justify-between border-t border-slate-200 pt-3 dark:border-slate-800"><span className="text-slate-600 dark:text-slate-300">Amount paid at admission</span><span className="font-mono font-semibold text-slate-900 dark:text-white">{formatINR(0)} · Unpaid</span></div>
                    </div>

                    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 text-xs dark:border-emerald-900/50 dark:bg-emerald-950/20">
                      <input
                        type="checkbox"
                        checked={form.sendWhatsappWelcome}
                        onChange={(e) => setForm({ ...form, sendWhatsappWelcome: e.target.checked })}
                        className="mt-0.5 h-4 w-4 accent-[#065F46]"
                      />
                      <span>
                        <span className="block font-semibold text-slate-900 dark:text-white">
                          Send WhatsApp welcome message &amp; enable rent alerts
                        </span>
                        <span className="mt-0.5 block text-[11px] text-slate-600 dark:text-slate-300">
                          Automatically sends the official joining confirmation message on admission and enables rent reminders &amp; payment receipts.
                        </span>
                      </span>
                    </label>
                  </>
                )}
              </div>
            )}

            </div>
            {admissionConflict && (
              <div className="px-4 pt-3 md:px-6">
                <DuplicateConflictBanner
                  conflict={admissionConflict}
                  onDismiss={() => setAdmissionConflict(null)}
                  onViewExisting={(rec) => {
                    setAdmissionConflict(null);
                    setWizardOpen(false);
                    navigate(rec.viewUrl || `/dashboard/tenants/${rec.id}`);
                  }}
                  onEditExisting={(rec) => {
                    setAdmissionConflict(null);
                    setWizardOpen(false);
                    navigate(rec.editUrl || `/dashboard/tenants/${rec.id}`);
                  }}
                  onCancel={() => {
                    setAdmissionConflict(null);
                    setWizardOpen(false);
                  }}
                />
              </div>
            )}
            <div className="mt-auto flex shrink-0 items-center gap-3 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur md:justify-between md:px-6 md:py-4 dark:border-white/10 dark:bg-[#0b131c]/95">
              <button
                type="button"
                onClick={() => {
                  if (step > 1) {
                    setStep(step - 1);
                  } else {
                    setWizardOpen(false);
                    setSearchParams({});
                  }
                }}
                className="inline-flex h-11 min-h-[44px] flex-1 items-center justify-center rounded-xl border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 md:flex-none dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {step > 1 ? 'Previous' : 'Cancel'}
              </button>
              {step < 4 ? (
                <button
                  type="button"
                  onClick={() => {
                    if (step === 1) {
                      if (!form.name.trim()) {
                        showToast('Resident full name is required', 'error');
                        return;
                      }
                      const digits = form.phone.replace(/\D/g, '');
                      const okPhone = digits.length === 10 || (digits.length === 12 && digits.startsWith('91'));
                      if (!okPhone) {
                        showToast('Enter a valid 10-digit Indian mobile number', 'error');
                        return;
                      }
                      const clean10 = normalizeFrontendPhone10(form.phone);
                      const dupPhone = tenants.find(
                        (t) =>
                          (!form.propertyId || t.propertyId === form.propertyId) &&
                          (t.status === 'ACTIVE' || t.status === 'NOTICE') &&
                          normalizeFrontendPhone10(t.phone) === clean10
                      );
                      if (dupPhone) {
                        setAdmissionConflict({
                          message: `An existing student (${dupPhone.name}) with phone ${clean10} was found in this hostel. Please review the existing record before creating another.`,
                          code: 'DUPLICATE_STUDENT_PHONE',
                          conflictRecord: {
                            entityType: 'TENANT',
                            id: dupPhone.id,
                            label: `${dupPhone.name} (${clean10})`,
                            viewUrl: `/dashboard/tenants/${dupPhone.id}`,
                            editUrl: `/dashboard/tenants/${dupPhone.id}`,
                            status: dupPhone.status,
                          },
                        });
                        return;
                      }
                      setAdmissionConflict(null);
                    }
                    if (step === 2) {
                      if (form.idNumberMasked.trim().length > 0) {
                        const check = validateMaskedIdNumber(form.idType, form.idNumberMasked);
                        if (!check.valid) {
                          showToast(check.message || 'Check ID number format', 'error');
                          return;
                        }
                      }
                      if (form.emergencyContactPhone.trim().length > 0) {
                        const digits = form.emergencyContactPhone.replace(/\D/g, '');
                        const okPhone = digits.length === 10 || (digits.length === 12 && digits.startsWith('91'));
                        if (!okPhone) {
                          showToast('Enter a valid 10-digit emergency contact phone or leave blank', 'error');
                          return;
                        }
                      }
                    }
                    if (step === 3 && !bedOptions.some((bed) => bed.id === form.bedId && isAssignableBed(bed))) {
                      showToast('Choose a vacant bed before continuing', 'error');
                      return;
                    }
                    setStep(step + 1);
                  }}
                  className="inline-flex h-11 min-h-[44px] flex-1 items-center justify-center rounded-xl bg-emerald-600 px-5 py-2 text-sm font-semibold text-white hover:bg-emerald-700 md:flex-none dark:bg-emerald-500 dark:text-slate-950 dark:hover:bg-emerald-400"
                >
                  Continue
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleOnboardSubmit}
                  disabled={submitting || !form.bedId}
                  className="pg-btn-primary h-11 min-h-[44px] flex-1 px-5 py-2 text-sm disabled:opacity-50 md:flex-none"
                >
                  {submitting
                    ? 'Saving...'
                    : form.admissionType === 'BOOK_MIGRATION'
                      ? isTe
                        ? 'విద్యార్థిని సేవ్ చేయండి'
                        : 'Save Staying Student'
                      : 'Confirm & Assign Bed'}
                </button>
              )}
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* Student Portal Invite Link Modal */}
      {inviteModalData && (
        <AccessibleModal
          open
          onClose={() => setInviteModalData(null)}
          ariaLabel="Student Portal Invitation"
        >
          <div className="pg-modal-panel max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-white/10 dark:bg-[#0B1220]">
            <div className="flex items-center justify-between pb-3">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                Portal Invite · {inviteModalData.tenantName}
              </h3>
              <button
                type="button"
                onClick={() => setInviteModalData(null)}
                aria-label="Close invite modal"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300">{inviteModalData.message}</p>
            {inviteModalData.email && (
              <p className="mt-1 font-mono text-xs text-slate-500 dark:text-slate-400">
                Email: {inviteModalData.email}
              </p>
            )}
            {inviteModalData.url && (
              <div className="mt-4 space-y-2 rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3 dark:border-emerald-400/25 dark:bg-emerald-500/5">
                <p className="text-[11px] font-semibold text-[#065F46] dark:text-emerald-400">
                  Single-use Invitation Link (Valid 24 hours)
                </p>
                <div className="flex gap-2">
                  <input
                    readOnly
                    value={inviteModalData.url}
                    aria-label="Student invitation link"
                    className="pg-input min-w-0 flex-1 px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(inviteModalData.url!).then(
                        () => showToast('Invitation link copied to clipboard'),
                        () => showToast('Could not copy link', 'error')
                      );
                    }}
                    className="pg-btn-primary px-3 py-1.5 text-xs"
                  >
                    <Copy className="h-3.5 w-3.5" />
                    <span>Copy</span>
                  </button>
                </div>
              </div>
            )}
            <div className="mt-5 flex justify-end">
              <button
                type="button"
                onClick={() => setInviteModalData(null)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Done
              </button>
            </div>
          </div>
        </AccessibleModal>
      )}

      {historicalModalOpen && (
        <AddHistoricalStayModal
          properties={allHistoricalProperties}
          defaultPropertyId={propertyFilter ? Number(propertyFilter) : undefined}
          onClose={() => {
            setHistoricalModalOpen(false);
            if (searchParams.get('historical') === '1') {
              const next = new URLSearchParams(searchParams);
              next.delete('historical');
              setSearchParams(next, { replace: true });
            }
          }}
          onSaved={async (msg) => {
            showToast(msg);
            await loadTenants();
          }}
        />
      )}

      {whatsappTarget && (
        <SendManualWhatsappModal
          target={whatsappTarget}
          onClose={() => setWhatsappTarget(null)}
        />
      )}
    </DashboardLayout>
  );
}
