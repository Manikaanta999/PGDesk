import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Briefcase,
  Building2,
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  IndianRupee,
  Link2,
  Mail,
  MessageCircle,
  Pencil,
  Phone,
  Plus,
  QrCode,
  Search,
  ShieldCheck,
  Upload,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { DeskSignoffModal, type DeskSignoffTarget } from '../../components/billing/DeskSignoffModal';
import { QuickDeskPayBar } from '../../components/billing/QuickDeskPayBar';
import {
  RecordPaymentModal,
  type RecordPaymentSubmitPayload,
  type RecordPaymentTarget,
} from '../../components/billing/RecordPaymentModal';
import { DueSplitBadges } from '../../components/billing/DueSplitBadges';
import { BulkInviteModal } from '../../components/tenants/BulkInviteModal';
import { SelfRegistrationLinkModal } from '../../components/tenants/SelfRegistrationLinkModal';
import { PendingRegistrationsPanel } from '../../components/tenants/PendingRegistrationsPanel';
import { SendManualWhatsappModal, type ManualWhatsappTarget } from '../../components/whatsapp/SendManualWhatsappModal';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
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
import {
  addMonthsToYearMonth,
  calculateAdmissionInvoice,
  compareYearMonth,
  formatYearMonthLabel,
  listYearMonthsRange,
  validateMaskedIdNumber,
  type ResidentDueBreakdown,
} from '../../lib/billing';
import { formatAccountLinkStatus, formatTenantStatus } from '../../lib/dashboardHelpers';
import {
  formatBedLabel,
  formatDateIN,
  formatIndianPhone,
  formatINR,
  formatRoomBedText,
  formatTitleCase,
} from '../../lib/format';
import { buildTenantsCsv, getTenantsCsvFilename } from '../../lib/tenantCsv';
import { uploadFileWithProgress } from '../../lib/fileUpload';

interface OpenInvoiceSummary {
  invoiceId: number;
  invoiceNumber: string;
  periodLabel: string;
  periodYear?: number;
  periodMonth?: number;
  source?: string;
  totalAmount: number;
  paidAmount: number;
  balanceDue: number;
}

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
  openInvoiceCount?: number;
  openInvoice?: OpenInvoiceSummary | null;
  openInvoices?: OpenInvoiceSummary[];
  dueBreakdown?: ResidentDueBreakdown | null;
  whatsappNotificationConsent?: boolean;
  whatsappNotificationOptOutAt?: string | null;
  occupation: string;
  companyOrCollege: string;
}

type ResidentsTab = 'DUES' | 'ALL' | 'LEFT';

const PAGE_SIZE = 25;

function getPaymentBadge(
  t: Pick<TenantRow, 'balanceDue' | 'paidTotal' | 'invoiceCount' | 'rentStatus'>,
  isTe: boolean
): { label: string; className: string } {
  if (t.balanceDue > 0) {
    const isPartPaid = t.rentStatus === 'PARTIAL' || (t.paidTotal ?? 0) > 0;
    return isPartPaid
      ? {
          label: isTe ? 'పాక్షికం (Part paid)' : 'Part paid',
          className:
            'border-amber-500/35 bg-amber-500/12 text-amber-800 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-300',
        }
      : {
          label: isTe ? 'బాకీ (Unpaid)' : 'Unpaid',
          className:
            'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-300',
        };
  }
  if ((t.invoiceCount ?? 0) === 0 || t.rentStatus === 'NO_INVOICE') {
    return {
      label: isTe ? 'చెల్లించలేదు (Unpaid)' : 'Unpaid',
      className:
        'border-amber-500/35 bg-amber-500/12 text-amber-800 dark:border-amber-400/35 dark:bg-amber-500/15 dark:text-amber-300',
    };
  }
  return {
    label: isTe ? 'చెల్లించారు (Paid)' : 'Paid',
    className:
      'border-emerald-500/35 bg-emerald-500/12 text-[#065F46] dark:border-emerald-400/35 dark:bg-emerald-500/15 dark:text-emerald-300',
  };
}

function formatCompactRoomBedBlock(
  roomNumber: string | null | undefined,
  bedLabel: string | null | undefined
): string {
  const room = (roomNumber || '').trim();
  const cleanBed = formatBedLabel(bedLabel);
  const bedShort = cleanBed.startsWith('Bed ') ? `B${cleanBed.slice(4)}` : cleanBed;
  if (room && cleanBed !== 'Unassigned') return `${room} · ${bedShort}`;
  if (room) return `Rm ${room}`;
  return cleanBed;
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
  const { language } = useLanguage();
  const isTe = language === 'te';
  const { showToast } = useToast();

  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [totalTenants, setTotalTenants] = useState(0);
  const [page, setPage] = useState(1);
  const [totalOutstanding, setTotalOutstanding] = useState(0);
  const [owingCount, setOwingCount] = useState(0);
  const [counts, setCounts] = useState<{ dues: number; all: number; movedOut: number }>({
    dues: 0,
    all: 0,
    movedOut: 0,
  });
  const [loading, setLoading] = useState(true);
  const [properties, setProperties] = useState<PropertyBrief[]>([]);
  const [allHistoricalProperties, setAllHistoricalProperties] = useState<PropertyBrief[]>([]);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [activeTabFilter, setActiveTabFilter] = useState<ResidentsTab>(() => {
    const raw = (searchParams.get('status') || '').toUpperCase();
    if (raw === 'LEFT') return 'LEFT';
    if (raw === 'DUES' || searchParams.get('dueOnly') === '1') return 'DUES';
    return 'ALL';
  });
  const [propertyFilter, setPropertyFilter] = useState(searchParams.get('propertyId') || '');
  const [hostelSheetOpen, setHostelSheetOpen] = useState(false);
  const [detailTenant, setDetailTenant] = useState<TenantRow | null>(null);
  const [payTargets, setPayTargets] = useState<RecordPaymentTarget[]>([]);
  const [activePayTarget, setActivePayTarget] = useState<RecordPaymentTarget | null>(null);
  const [payInitialFifo, setPayInitialFifo] = useState(false);
  const [recordingPayment, setRecordingPayment] = useState(false);
  const [signoffTarget, setSignoffTarget] = useState<DeskSignoffTarget | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);
  const savedScrollYRef = useRef<number | null>(null);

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
  const [inviteModalData, setInviteModalData] = useState<{
    tenantName: string;
    email: string;
    phone?: string | null;
    url?: string;
    whatsappShareUrl?: string;
    message: string;
  } | null>(null);
  const [bulkInviteOpen, setBulkInviteOpen] = useState(false);
  const [selfRegOpen, setSelfRegOpen] = useState(false);
  const [pendingRegCount, setPendingRegCount] = useState(0);
  const [pendingTabActive, setPendingTabActive] = useState(
    () => (searchParams.get('tab') || '').toLowerCase() === 'pending'
  );
  const [admissionIdempotencyKey, setAdmissionIdempotencyKey] = useState(() =>
    typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `adm-${Date.now()}`
  );

  const formatLocalYmd = () => {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  };
  const todayStr = formatLocalYmd();
  const currentYm = todayStr.slice(0, 7);
  const previousYm = addMonthsToYearMonth(currentYm, -1);

  const [showExactJoinDate, setShowExactJoinDate] = useState(false);
  const [specificPastMonth, setSpecificPastMonth] = useState('');
  const [pastDueRangeOpen, setPastDueRangeOpen] = useState(false);
  const [pastDueRangeFrom, setPastDueRangeFrom] = useState('');
  const [pastDueRangeTo, setPastDueRangeTo] = useState('');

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
    joiningMonth: currentYm,
    joinDate: todayStr,
    monthlyRent: Number(searchParams.get('rent') || 6000),
    securityDeposit: 0,
    currentMonthStatus: (searchParams.get('mode') === 'book' ? 'PAID' : 'UNPAID') as
      | 'UNPAID'
      | 'PARTIAL'
      | 'PAID'
      | 'START_NEXT_MONTH',
    currentMonthPartialDue: 0,
    hasPastDues: false,
    pastDues: [] as Array<{ periodMonth: string; dueAmount: number; note: string }>,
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
          currentMonthStatus: 'PAID',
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

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
    }, 180);
    return () => globalThis.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setPage(1);
  }, [activeTabFilter, propertyFilter, debouncedSearch]);

  const preserveScroll = useCallback(() => {
    if (typeof window !== 'undefined') {
      savedScrollYRef.current = window.scrollY;
    }
  }, []);

  const restoreScrollIfSaved = useCallback(() => {
    const y = savedScrollYRef.current;
    if (y === null || typeof window === 'undefined' || typeof window.scrollTo !== 'function') return;
    savedScrollYRef.current = null;
    if (typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => window.scrollTo({ top: y, behavior: 'auto' }));
    } else {
      window.scrollTo({ top: y, behavior: 'auto' });
    }
  }, []);

  const loadTenants = useCallback(async (opts?: { keepScroll?: boolean }) => {
    const params = new URLSearchParams({
      page: String(page),
      pageSize: String(PAGE_SIZE),
      sortBy: 'DUE_DESC',
    });
    if (activeTabFilter === 'DUES') {
      params.set('status', 'DUES');
      params.set('dueOnly', 'true');
    } else if (activeTabFilter === 'LEFT') {
      params.set('status', 'LEFT');
    } else {
      params.set('status', 'ALL');
    }
    if (propertyFilter) params.set('propertyId', propertyFilter);
    if (debouncedSearch) params.set('search', debouncedSearch);

    setLoadError(null);
    if (!opts?.keepScroll) setLoading(true);
    try {
      const regQs = propertyFilter
        ? `?status=PENDING&propertyId=${encodeURIComponent(propertyFilter)}`
        : '?status=PENDING';
      const [tRes, pRes, regRes] = await Promise.all([
        apiFetch<{
          tenants: TenantRow[];
          total?: number;
          totalOutstanding?: number;
          owingCount?: number;
          counts?: { dues: number; all: number; movedOut: number };
        }>(`/api/tenants?${params.toString()}`),
        apiFetch<{ properties: PropertyBrief[]; archivedProperties?: PropertyBrief[] }>('/api/properties'),
        (isOwner || user?.role === 'MANAGER')
          ? apiFetch<{ summary?: { pendingCount?: number } }>(`/api/registrations${regQs}`).catch(() => ({
              summary: { pendingCount: 0 },
            }))
          : Promise.resolve({ summary: { pendingCount: 0 } }),
      ]);
      if (typeof regRes?.summary?.pendingCount === 'number') {
        setPendingRegCount(regRes.summary.pendingCount);
      }
      const list = Array.isArray(tRes.tenants) ? tRes.tenants : [];
      setTenants(list);
      setTotalTenants(typeof tRes.total === 'number' ? tRes.total : list.length);
      setTotalOutstanding(
        typeof tRes.totalOutstanding === 'number'
          ? tRes.totalOutstanding
          : list.reduce((s, r) => s + Math.max(0, r.balanceDue || 0), 0)
      );
      setOwingCount(
        typeof tRes.owingCount === 'number'
          ? tRes.owingCount
          : list.filter((r) => (r.balanceDue || 0) > 0).length
      );
      if (tRes.counts) {
        setCounts(tRes.counts);
      } else {
        setCounts({
          dues: list.filter((r) => (r.balanceDue || 0) > 0).length,
          all: list.length,
          movedOut: list.filter((r) => r.status === 'LEFT').length,
        });
      }
      setProperties(pRes.properties);
      setAllHistoricalProperties([...pRes.properties, ...(pRes.archivedProperties ?? [])]);
      if (pRes.properties.length > 0) {
        setForm((prev) => ({ ...prev, propertyId: prev.propertyId || pRes.properties[0].id }));
      }
      if (opts?.keepScroll) restoreScrollIfSaved();
    } catch (err: any) {
      const msg = err.message || 'Failed to load residents';
      setLoadError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [activeTabFilter, propertyFilter, debouncedSearch, page, showToast, restoreScrollIfSaved]);

  useEffect(() => {
    void loadTenants();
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
          roomCategory?: 'RENTABLE' | 'MANAGEMENT';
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
        for (const f of res.floors ?? []) {
          for (const r of f.rooms ?? []) {
            if (r.roomCategory === 'MANAGEMENT') continue;
            for (const b of r.beds ?? []) {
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

  const isPriorJoining = compareYearMonth(form.joiningMonth, currentYm) < 0;
  const eligiblePastMonths = useMemo(() => {
    if (!isPriorJoining) return [];
    return listYearMonthsRange(form.joiningMonth, previousYm);
  }, [isPriorJoining, form.joiningMonth, previousYm]);

  const unaddedPastMonths = useMemo(() => {
    const added = new Set(form.pastDues.map((p) => p.periodMonth));
    return eligiblePastMonths.filter((m) => !added.has(m));
  }, [eligiblePastMonths, form.pastDues]);

  const currentMonthEstimatedDue = useMemo(() => {
    if (form.currentMonthStatus === 'PAID' || form.currentMonthStatus === 'START_NEXT_MONTH') return 0;
    if (form.currentMonthStatus === 'PARTIAL') {
      return Math.max(0, Math.round(form.currentMonthPartialDue || 0));
    }
    return isPriorJoining ? Math.max(0, Math.round(form.monthlyRent || 0)) : admissionPreview.amount;
  }, [form.currentMonthStatus, form.currentMonthPartialDue, form.monthlyRent, isPriorJoining, admissionPreview.amount]);

  const pastMonthsEstimatedTotal = useMemo(() => {
    if (!isPriorJoining || !form.hasPastDues) return 0;
    return form.pastDues.reduce((sum, item) => sum + Math.max(0, Math.round(item.dueAmount || 0)), 0);
  }, [isPriorJoining, form.hasPastDues, form.pastDues]);

  const handleOnboardSubmit = async (opts?: { saveAndAddNext?: boolean }) => {
    if (submitting || onboardSubmitRef.current) return;
    if (form.monthlyRent < 1000) {
      showToast('Monthly rent must be at least ₹1,000', 'error');
      return;
    }
    if (
      form.currentMonthStatus === 'PARTIAL' &&
      (!form.currentMonthPartialDue || form.currentMonthPartialDue < 1)
    ) {
      showToast('Enter remaining unpaid balance for this month (at least ₹1)', 'error');
      return;
    }
    const activePastDues =
      isPriorJoining && form.hasPastDues
        ? form.pastDues
            .map((p) => ({
              periodMonth: p.periodMonth,
              dueAmount: Math.round(p.dueAmount || 0),
              originalRentAmount: Math.round(form.monthlyRent || 0) || undefined,
              note: p.note.trim() || undefined,
            }))
            .filter((p) => p.dueAmount > 0)
        : [];

    if (isPriorJoining && form.hasPastDues && activePastDues.length !== form.pastDues.length) {
      showToast('Each added past due month must have an amount of at least ₹1', 'error');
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
      const effectiveJoinDate =
        showExactJoinDate || form.joiningMonth === currentYm
          ? form.joinDate
          : `${form.joiningMonth}-01`;
      const isHistoricalMigration = isPriorJoining || activePastDues.length > 0;
      const shouldSendWelcome = !isHistoricalMigration && form.sendWhatsappWelcome;

      const admitted = await apiFetch<{
        whatsappWelcome?: { status?: string; reason?: string; error?: string };
      }>('/api/tenants', {
        method: 'POST',
        body: JSON.stringify({
          name: form.name,
          phone: form.phone,
          email: form.email,
          occupation: form.occupation,
          companyOrCollege: form.companyOrCollege,
          permanentAddress: form.permanentAddress,
          emergencyContactName: form.emergencyContactName,
          emergencyContactPhone: form.emergencyContactPhone,
          idType: form.idType,
          idNumberMasked: form.idNumberMasked,
          idDocumentUrl: form.idDocumentUrl,
          propertyId: form.propertyId,
          bedId: form.bedId,
          joiningMonth: form.joiningMonth,
          joinDate: effectiveJoinDate,
          monthlyRent: form.monthlyRent,
          securityDeposit: form.securityDeposit,
          currentMonthBilling: {
            status: form.currentMonthStatus,
            dueAmount:
              form.currentMonthStatus === 'PARTIAL' ? form.currentMonthPartialDue : undefined,
          },
          pastDues: activePastDues,
          sendWhatsappWelcome: shouldSendWelcome,
          idempotencyKey: admissionIdempotencyKey,
          ...(form.enquiryId ? { enquiryId: form.enquiryId } : {}),
        }),
      });
      const waStatus = admitted?.whatsappWelcome?.status;
      const waSuffix = isHistoricalMigration
        ? ''
        : waStatus === 'SENT'
          ? ' WhatsApp welcome message sent.'
          : waStatus === 'QUEUED'
            ? ' WhatsApp welcome message queued.'
            : waStatus === 'FAILED'
              ? ' WhatsApp welcome delivery failed (can retry from profile).'
              : shouldSendWelcome && admitted?.whatsappWelcome?.reason
                ? ` WhatsApp welcome skipped (${admitted.whatsappWelcome.reason}).`
                : '';

      const totalSavedDue = currentMonthEstimatedDue + pastMonthsEstimatedTotal;
      const successMsg = isHistoricalMigration
        ? `${onboardedName} added! Total due ₹${totalSavedDue.toLocaleString('en-IN')} (${activePastDues.length} past ${activePastDues.length === 1 ? 'mo' : 'mos'}). Zero alerts sent.`
        : `${onboardedName} added! ${form.currentMonthStatus === 'PAID' ? 'Current month marked Paid.' : form.currentMonthStatus === 'START_NEXT_MONTH' ? 'Billing starts next month.' : `Current due ₹${totalSavedDue.toLocaleString('en-IN')}.`}${waSuffix}`;

      showToast(successMsg);
      const nextKey =
        typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `adm-${Date.now()}`;
      setAdmissionIdempotencyKey(nextKey);
      const resetToday = formatLocalYmd();
      const resetYm = resetToday.slice(0, 7);
      const keepPropId = form.propertyId || properties[0]?.id || 0;
      const keepRent = form.monthlyRent || 6000;

      setShowExactJoinDate(false);
      setSpecificPastMonth('');
      setPastDueRangeOpen(false);
      setPastDueRangeFrom('');
      setPastDueRangeTo('');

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
        propertyId: keepPropId,
        bedId: 0,
        joiningMonth: resetYm,
        joinDate: resetToday,
        monthlyRent: keepRent,
        securityDeposit: 0,
        currentMonthStatus: 'UNPAID',
        currentMonthPartialDue: 0,
        hasPastDues: false,
        pastDues: [],
        sendWhatsappWelcome: true,
      });

      if (opts?.saveAndAddNext) {
        setStep(1);
        setWizardOpen(true);
      } else {
        setWizardOpen(false);
        setStep(1);
        setSearchInput('');
        setDebouncedSearch('');
        setActiveTabFilter('ALL');
        setPropertyFilter('');
        setPage(1);
        setSearchParams({});
      }
      await loadTenants({ keepScroll: !opts?.saveAndAddNext });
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
      const params = new URLSearchParams({ pageSize: '100', sortBy: 'DUE_DESC' });
      if (activeTabFilter === 'DUES') {
        params.set('status', 'DUES');
        params.set('dueOnly', 'true');
      } else if (activeTabFilter === 'LEFT') {
        params.set('status', 'LEFT');
      }
      if (propertyFilter) params.set('propertyId', propertyFilter);
      if (debouncedSearch) params.set('search', debouncedSearch);

      const exported: TenantRow[] = [];
      let total = 0;
      let nextPage = 1;
      do {
        params.set('page', String(nextPage));
        const result = await apiFetch<{
          tenants: TenantRow[];
          total: number;
          pageSize: number;
        }>(`/api/tenants?${params.toString()}`);
        exported.push(...result.tenants);
        total = result.total;
        nextPage += 1;
      } while (exported.length < total);

      if (exported.length === 0) {
        showToast('No matching residents to export', 'info');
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
      showToast(`Exported ${exported.length} resident${exported.length === 1 ? '' : 's'} to CSV`);
    } catch (error: any) {
      showToast(error.message || 'Could not export resident records.', 'error');
    } finally {
      setExportingCsv(false);
    }
  };

  const openRecordPaymentForTenant = useCallback(
    async (t: TenantRow, specificInvoiceId?: number) => {
      preserveScroll();
      const preloadedTargets: RecordPaymentTarget[] = (t.openInvoices ?? []).map((inv) => ({
        invoiceId: inv.invoiceId,
        tenantId: t.id,
        invoiceNumber: inv.invoiceNumber,
        tenantName: t.name,
        roomNumber: t.roomNumber,
        bedLabel: formatBedLabel(t.bedLabel),
        periodLabel: inv.periodLabel,
        periodYear: inv.periodYear,
        periodMonth: inv.periodMonth,
        totalAmount: inv.totalAmount,
        paidAmount: inv.paidAmount,
        balanceDue: inv.balanceDue,
        tenantPhone: t.phone || undefined,
        whatsappNotificationConsent: t.whatsappNotificationConsent,
        whatsappOptedOut: Boolean(t.whatsappNotificationOptOutAt),
      }));

      const fallbackSingle = t.openInvoice
        ? {
            invoiceId: t.openInvoice.invoiceId,
            tenantId: t.id,
            invoiceNumber: t.openInvoice.invoiceNumber,
            tenantName: t.name,
            roomNumber: t.roomNumber,
            bedLabel: formatBedLabel(t.bedLabel),
            periodLabel: t.openInvoice.periodLabel,
            periodYear: t.openInvoice.periodYear,
            periodMonth: t.openInvoice.periodMonth,
            totalAmount: t.openInvoice.totalAmount,
            paidAmount: t.openInvoice.paidAmount,
            balanceDue: t.openInvoice.balanceDue,
            tenantPhone: t.phone || undefined,
            whatsappNotificationConsent: t.whatsappNotificationConsent,
            whatsappOptedOut: Boolean(t.whatsappNotificationOptOutAt),
          }
        : null;

      if (preloadedTargets.length > 0) {
        const picked =
          (specificInvoiceId
            ? preloadedTargets.find((opt) => opt.invoiceId === specificInvoiceId)
            : undefined) ?? preloadedTargets[0]!;
        setPayTargets(preloadedTargets);
        setActivePayTarget(picked);
        setPayInitialFifo(!specificInvoiceId && preloadedTargets.length > 1);
        return;
      }

      if (fallbackSingle) {
        setPayTargets([fallbackSingle]);
        setActivePayTarget(fallbackSingle);
        setPayInitialFifo(false);
      }

      if (!fallbackSingle || (t.openInvoiceCount ?? 0) > 1) {
        try {
          const invRes = await apiFetch<{
            invoices: Array<{
              id: number;
              invoiceNumber: string;
              periodLabel: string;
              periodYear?: number;
              periodMonth?: number;
              amount: number;
              paidAmount: number;
              balanceDue: number;
              tenantName: string;
              tenantPhone?: string;
              roomNumber?: string;
              bedLabel?: string;
              whatsappNotificationConsent?: boolean;
              whatsappOptedOut?: boolean;
            }>;
          }>(`/api/billing/invoices?tenantId=${t.id}&pageSize=50`);
          const openTargets: RecordPaymentTarget[] = (invRes.invoices || [])
            .filter((inv) => inv.balanceDue > 0)
            .map((inv) => ({
              invoiceId: inv.id,
              tenantId: t.id,
              invoiceNumber: inv.invoiceNumber,
              tenantName: inv.tenantName || t.name,
              roomNumber: inv.roomNumber || t.roomNumber,
              bedLabel: formatBedLabel(inv.bedLabel || t.bedLabel),
              periodLabel: inv.periodLabel,
              periodYear: inv.periodYear,
              periodMonth: inv.periodMonth,
              totalAmount: inv.amount,
              paidAmount: inv.paidAmount,
              balanceDue: inv.balanceDue,
              tenantPhone: inv.tenantPhone || t.phone || undefined,
              whatsappNotificationConsent:
                inv.whatsappNotificationConsent ?? t.whatsappNotificationConsent,
              whatsappOptedOut: inv.whatsappOptedOut ?? Boolean(t.whatsappNotificationOptOutAt),
            }));
          if (openTargets.length > 0) {
            const picked =
              (specificInvoiceId
                ? openTargets.find((opt) => opt.invoiceId === specificInvoiceId)
                : undefined) ?? openTargets[0]!;
            setPayTargets(openTargets);
            setActivePayTarget(picked);
            setPayInitialFifo(!specificInvoiceId && openTargets.length > 1);
            return;
          }
          if (!fallbackSingle) {
            showToast('No unpaid billing invoice found for this resident.', 'info');
            navigate(`/dashboard/billing?search=${encodeURIComponent(t.name)}`);
          }
        } catch {
          if (!fallbackSingle) {
            navigate(`/dashboard/billing?search=${encodeURIComponent(t.name)}`);
          }
        }
      }
    },
    [navigate, preserveScroll, showToast]
  );

  const handleConfirmRecordPayment = async (payload: RecordPaymentSubmitPayload) => {
    if (recordingPayment) return;
    preserveScroll();
    setRecordingPayment(true);
    const savedTarget = activePayTarget;
    try {
      const res =
        payload.useFifo && payload.tenantId
          ? await apiFetch<{
              payment: { id: number; amount: number; method: string };
              confirmUrl?: string;
            }>(`/api/billing/tenants/${payload.tenantId}/payments`, {
              method: 'POST',
              body: JSON.stringify({
                amount: payload.amount,
                method: payload.method,
                reference: payload.reference,
                paidAt: payload.paidAt,
                screenshotUrl: payload.screenshotUrl,
                notes: payload.notes,
                idempotencyKey: payload.idempotencyKey,
                sendWhatsappReceipt: payload.sendWhatsappReceipt,
              }),
            })
          : await apiFetch<{
              payment: { id: number; amount: number; method: string };
              confirmUrl?: string;
            }>('/api/billing/payments', {
              method: 'POST',
              body: JSON.stringify({
                invoiceId: payload.invoiceId,
                amount: payload.amount,
                method: payload.method,
                reference: payload.reference,
                paidAt: payload.paidAt,
                screenshotUrl: payload.screenshotUrl,
                notes: payload.notes,
                idempotencyKey: payload.idempotencyKey,
                sendWhatsappReceipt: payload.sendWhatsappReceipt,
              }),
            });
      showToast(`Payment of ${formatINR(payload.amount)} saved.`, 'success');
      setActivePayTarget(null);
      setPayTargets([]);
      setDetailTenant(null);
      if (savedTarget && res?.payment?.id) {
        setSignoffTarget({
          paymentId: res.payment.id,
          tenantName: savedTarget.tenantName,
          amount: res.payment.amount,
          method: res.payment.method,
          periodLabel: savedTarget.periodLabel,
          invoiceNumber: savedTarget.invoiceNumber,
          confirmUrl: res.confirmUrl,
        });
      }
      await loadTenants({ keepScroll: true });
    } catch (err: any) {
      showToast(err.message || 'Could not record payment', 'error');
    } finally {
      setRecordingPayment(false);
    }
  };

  const openWhatsappForTenant = (t: TenantRow) => {
    preserveScroll();
    setWhatsappTarget({
      tenantId: t.id,
      tenantName: t.name,
      phone: t.phone,
      invoiceId: t.openInvoice?.invoiceId,
      invoiceNumber: t.openInvoice?.invoiceNumber,
      balanceDue: t.balanceDue,
      paidAmount: t.paidTotal,
      whatsappOptedOut: Boolean(t.whatsappNotificationOptOutAt),
      defaultType: t.balanceDue > 0 ? 'RENT_REMINDER' : 'TENANT_ADMISSION',
    });
  };

  const handleIssueStudentInvite = useCallback(async (tenant: TenantRow) => {
    preserveScroll();
    setInviteBusyId(tenant.id);
    try {
      const res = await apiFetch<{
        message?: string;
        invitationUrl?: string;
        whatsappShareUrl?: string;
      }>(
        `/api/invitations/tenants/${tenant.id}`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      setInviteModalData({
        tenantName: tenant.name,
        email: tenant.email || '',
        phone: tenant.phone,
        url: res.invitationUrl,
        whatsappShareUrl: res.whatsappShareUrl,
        message: res.message || 'Student portal invitation issued.',
      });
      showToast(res.message || 'Invitation issued');
    } catch (err: any) {
      showToast(err.message || 'Could not generate invite link', 'error');
    } finally {
      setInviteBusyId(null);
    }
  }, [preserveScroll, showToast]);

  const openAddWizard = () => {
    preserveScroll();
    setAdmissionIdempotencyKey(
      typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `adm-${Date.now()}`
    );
    setStep(1);
    setWizardOpen(true);
  };

  const selectedPropertyName = useMemo(() => {
    if (!propertyFilter) return isTe ? 'అన్ని హాస్టళ్లు' : 'All Hostels';
    const match = allHistoricalProperties.find((p) => String(p.id) === propertyFilter);
    return match ? match.name : isTe ? 'హాస్టల్' : 'Hostel';
  }, [allHistoricalProperties, isTe, propertyFilter]);

  const hasActiveFilters = Boolean(debouncedSearch || propertyFilter || activeTabFilter !== 'ALL');
  const totalPages = Math.max(1, Math.ceil(totalTenants / PAGE_SIZE));

  return (
    <DashboardLayout
      title={isTe ? 'నివాసులు (Residents)' : 'Residents'}
      mobileTitle={isTe ? 'నివాసులు' : 'Residents'}
      breadcrumb="Home / Residents"
      hideBreadcrumbOnMobile
      hideActionsOnMobile
      inlineHeaderControl={
        <button
          type="button"
          onClick={openAddWizard}
          className="pg-btn-primary h-11 min-h-[44px] shrink-0 px-3.5 text-sm whitespace-nowrap"
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {isTe ? 'చేర్చు' : 'Add'}
            <span className="sr-only sm:not-sr-only"> Student</span>
          </span>
        </button>
      }
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {(isOwner || user?.role === 'MANAGER') && (
            <button
              type="button"
              onClick={() => {
                preserveScroll();
                setSelfRegOpen(true);
              }}
              className="pg-btn-secondary min-h-[44px] px-3.5 py-2 text-xs whitespace-nowrap"
            >
              <QrCode className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <span>{isTe ? 'జాయిన్ లింక్ & QR' : 'Join Link & QR'}</span>
            </button>
          )}
          {(isOwner || user?.role === 'MANAGER') && (
            <button
              type="button"
              onClick={() => {
                preserveScroll();
                setBulkInviteOpen(true);
              }}
              className="pg-btn-secondary min-h-[44px] px-3.5 py-2 text-xs whitespace-nowrap"
            >
              <Mail className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
              <span>{isTe ? 'బల్క్ ఆహ్వానం' : 'Invite Students'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleDownloadCsv()}
            disabled={exportingCsv || totalTenants === 0}
            className="pg-btn-secondary min-h-[44px] px-3.5 py-2 text-xs disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            <span>{exportingCsv ? 'Preparing CSV...' : 'Download CSV'}</span>
          </button>
          <button
            type="button"
            onClick={openAddWizard}
            className="pg-btn-primary min-h-[44px] px-4 py-2 text-xs whitespace-nowrap"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{isTe ? 'విద్యార్థిని చేర్చండి' : 'Add Student'}</span>
          </button>
        </div>
      }
    >
      <div className="min-w-0 space-y-3.5">
        {/* 1. Compact Outstanding Summary Strip */}
        <section
          aria-label={isTe ? 'మొత్తం బాకీ సారాంశం' : 'Outstanding dues summary'}
          className="pg-card-static flex min-w-0 flex-wrap items-center justify-between gap-3 px-4 py-3.5"
        >
          <div className="min-w-0">
            <p className="text-xs font-medium text-slate-600 dark:text-slate-300">
              {isTe ? 'మొత్తం రావలసిన బాకీ' : 'Total outstanding'}
            </p>
            <p
              data-testid="residents-total-outstanding"
              className={`mt-0.5 font-mono text-2xl font-bold tabular-nums ${
                totalOutstanding > 0
                  ? 'text-rose-600 dark:text-rose-400'
                  : 'text-[#065F46] dark:text-emerald-400'
              }`}
            >
              {formatINR(totalOutstanding)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span
              data-testid="residents-owing-count"
              className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-semibold tabular-nums ${
                owingCount > 0
                  ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 dark:border-rose-400/35 dark:bg-rose-500/15 dark:text-rose-300'
                  : 'border-emerald-500/35 bg-emerald-500/10 text-[#065F46] dark:border-emerald-400/35 dark:bg-emerald-500/15 dark:text-emerald-300'
              }`}
            >
              <Users className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {owingCount}{' '}
                {isTe
                  ? owingCount === 1
                    ? 'నివాసి బాకీ'
                    : 'మంది బాకీ'
                  : owingCount === 1
                    ? 'resident owes'
                    : 'residents owe'}
              </span>
            </span>
          </div>
        </section>

        {/* 2. Sticky Search + Filters (Dues | All | Moved out + Hostel Sheet Trigger) */}
        <section
          aria-label={isTe ? 'శోధన మరియు ఫిల్టర్లు' : 'Search and filters'}
          className="sticky top-[57px] z-20 -mx-4 border-y border-slate-200/80 bg-[#f1f8f5]/95 px-4 py-2.5 sm:-mx-6 sm:px-6 md:top-[69px] lg:-mx-8 lg:px-8 dark:border-white/10 dark:bg-[#030712]/95"
        >
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  inputMode="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder={isTe ? 'పేరు, ఫోన్, గది నం. వెతకండి...' : 'Search name, mobile, room #...'}
                  aria-label={isTe ? 'నివాసులను వెతకండి' : 'Search residents by name, mobile, or room'}
                  className="h-11 min-h-[44px] w-full min-w-0 rounded-xl border border-slate-200 bg-white pl-10 pr-11 text-base text-slate-900 placeholder:text-slate-400 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-slate-700 dark:bg-[#050A14] dark:text-slate-100"
                />
                {searchInput.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSearchInput('')}
                    aria-label="Clear search"
                    className="absolute right-0 top-0 inline-flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-r-xl text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-white"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => {
                  preserveScroll();
                  setHostelSheetOpen(true);
                }}
                aria-haspopup="dialog"
                aria-expanded={hostelSheetOpen}
                className={`inline-flex h-11 min-h-[44px] max-w-[44%] shrink-0 items-center gap-1.5 rounded-xl border px-3 text-sm font-semibold transition-colors ${
                  propertyFilter
                    ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400/50 dark:bg-emerald-500/15 dark:text-emerald-300'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-500/50 dark:border-slate-700 dark:bg-[#0B1220] dark:text-slate-200'
                }`}
              >
                <Building2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{selectedPropertyName}</span>
                <ChevronDown className="h-3.5 w-3.5 shrink-0 opacity-75" aria-hidden="true" />
              </button>
            </div>

            <div role="tablist" aria-label="Filter residents by status" className="flex min-w-0 flex-wrap items-center gap-2">
              {(
                [
                  { id: 'DUES' as const, label: isTe ? 'బాకీలు' : 'Dues', count: counts.dues },
                  { id: 'ALL' as const, label: isTe ? 'అందరూ' : 'All', count: counts.all },
                  { id: 'LEFT' as const, label: isTe ? 'ఖాళీ చేసినవారు' : 'Moved out', count: counts.movedOut },
                ] as const
              ).map((tab) => {
                const selected = !pendingTabActive && activeTabFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => {
                      setPendingTabActive(false);
                      setActiveTabFilter(tab.id);
                    }}
                    className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-sm font-semibold transition-colors ${
                      selected
                        ? 'border-[#065F46] bg-[#065F46] text-white dark:border-emerald-400 dark:bg-emerald-500 dark:text-slate-950'
                        : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-500/40 dark:border-slate-700/80 dark:bg-[#0B1220] dark:text-slate-200'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`font-mono text-xs tabular-nums ${
                        selected ? 'opacity-90' : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
              {(isOwner || user?.role === 'MANAGER') && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={pendingTabActive}
                  onClick={() => setPendingTabActive(true)}
                  className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border px-3.5 py-2 text-sm font-semibold whitespace-nowrap transition-colors ${
                    pendingTabActive
                      ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:border-amber-400/50 dark:bg-amber-500/20 dark:text-amber-200'
                      : 'border-slate-200 bg-white text-slate-700 hover:border-amber-500/40 dark:border-slate-700/80 dark:bg-[#0B1220] dark:text-slate-200'
                  }`}
                >
                  <UserCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{isTe ? 'పెండింగ్ ఆమోదాలు' : 'Pending Approvals'}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 font-mono text-xs tabular-nums ${
                      pendingRegCount > 0
                        ? 'bg-amber-500 font-bold text-slate-950'
                        : 'bg-slate-200/70 text-slate-600 dark:bg-white/10 dark:text-slate-300'
                    }`}
                  >
                    {pendingRegCount}
                  </span>
                </button>
              )}
              {(isOwner || user?.role === 'MANAGER') && (
                <div className="ml-auto flex items-center gap-2 md:hidden">
                  <button
                    type="button"
                    onClick={() => {
                      preserveScroll();
                      setSelfRegOpen(true);
                    }}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-[#065F46] transition-colors hover:bg-emerald-500/15 dark:border-emerald-400/35 dark:bg-emerald-500/15 dark:text-emerald-300"
                  >
                    <QrCode className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{isTe ? 'జాయిన్ QR' : 'Join QR'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      preserveScroll();
                      setBulkInviteOpen(true);
                    }}
                    className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-[#065F46] transition-colors hover:bg-emerald-500/15 dark:border-emerald-400/35 dark:bg-emerald-500/15 dark:text-emerald-300"
                  >
                    <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{isTe ? 'బల్క్ ఆహ్వానం' : 'Invite'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>

        {/* 3. Error State */}
        {loadError && (
          <ErrorRetryCard
            title="Could not load residents"
            message={loadError}
            onRetry={() => void loadTenants()}
          />
        )}

        {pendingTabActive && (isOwner || user?.role === 'MANAGER') && (
          <PendingRegistrationsPanel
            propertyId={propertyFilter ? Number(propertyFilter) : undefined}
            onCountChange={(count) => setPendingRegCount(count)}
            onApprovedAny={async () => {
              await loadTenants({ keepScroll: true });
            }}
            onOpenSelfRegSettings={() => {
              preserveScroll();
              setSelfRegOpen(true);
            }}
          />
        )}

        {/* 4. Container Query Resident List: 1 col (<640px) -> 2 cols (>=640px) -> Table (>=1100px) */}
        <div className={pendingTabActive && (isOwner || user?.role === 'MANAGER') ? 'hidden' : '@container min-w-0'}>
          {loading ? (
            <div
              aria-busy="true"
              aria-label="Loading residents"
              className="grid min-w-0 grid-cols-1 gap-3 @[640px]:grid-cols-2"
            >
              {[1, 2, 3, 4].map((idx) => (
                <div
                  key={idx}
                  data-testid="resident-skeleton-card"
                  className="pg-card-static min-w-0 animate-pulse space-y-3 p-4"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="h-7 w-24 rounded-lg bg-slate-200 dark:bg-slate-800" />
                    <div className="h-5 w-16 rounded-lg bg-slate-200 dark:bg-slate-800" />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="h-4 w-32 rounded bg-slate-200 dark:bg-slate-800" />
                    <div className="h-6 w-20 rounded-full bg-slate-200 dark:bg-slate-800" />
                  </div>
                </div>
              ))}
            </div>
          ) : tenants.length === 0 ? (
            activeTabFilter === 'DUES' && !debouncedSearch && !propertyFilter ? (
              <div className="pg-card-static flex min-w-0 flex-col items-center justify-center px-4 py-10 text-center">
                <span className="inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-emerald-500/12 text-[#065F46] dark:bg-emerald-500/20 dark:text-emerald-400">
                  <Check className="h-6 w-6" aria-hidden="true" />
                </span>
                <p className="mt-3 font-display text-base font-bold text-slate-900 dark:text-white">
                  {isTe ? 'ఎలాంటి బాకీలు లేవు (No dues pending)' : 'No dues pending'}
                </p>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                  {isTe
                    ? 'ఈ హాస్టల్‌లో ప్రస్తుతం రావలసిన అద్దె బాకీ లేదు.'
                    : 'All residents are settled up on rent.'}
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTabFilter('ALL')}
                  className="pg-btn-secondary mt-4 min-h-[44px] px-4 text-sm"
                >
                  {isTe ? 'అందరు నివాసులను చూడండి' : 'View all residents'}
                </button>
              </div>
            ) : (
              <div className="pg-card-static flex min-w-0 flex-col items-center justify-center px-4 py-10 text-center">
                <p className="font-display text-base font-bold text-slate-900 dark:text-white">
                  {isTe ? 'సరిపోయే నివాసులు లేరు (No matches)' : 'No matches'}
                </p>
                <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
                  {hasActiveFilters
                    ? isTe
                      ? 'మీ శోధన లేదా ఫిల్టర్‌లను మార్చి ప్రయత్నించండి.'
                      : 'Try clearing your search or changing the active filters.'
                    : isTe
                      ? 'మొదటి నివాసిని చేర్చడానికి Add నొక్కండి.'
                      : 'Tap Add to onboard your first resident.'}
                </p>
                {hasActiveFilters ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchInput('');
                      setDebouncedSearch('');
                      setPropertyFilter('');
                      setActiveTabFilter('ALL');
                    }}
                    className="pg-btn-secondary mt-4 min-h-[44px] px-4 text-sm"
                  >
                    {isTe ? 'ఫిల్టర్‌లు తొలగించు' : 'Clear filters'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={openAddWizard}
                    className="pg-btn-primary mt-4 min-h-[44px] px-4 text-sm"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>{isTe ? 'నివాసిని చేర్చండి' : 'Add resident'}</span>
                  </button>
                )}
              </div>
            )
          ) : (
            <>
              {/* Phone (1 col) & Tablet (2 cols >=640px container width) Cards */}
              <div className="grid min-w-0 grid-cols-1 gap-3 @[640px]:grid-cols-2 @[1100px]:hidden">
                {tenants.map((t) => {
                  const roomBedShort =
                    t.recordSource === 'HISTORICAL_IMPORT'
                      ? t.historicalRoomNumber || t.historicalBedLabel || 'Ref'
                      : formatCompactRoomBedBlock(t.roomNumber, t.bedLabel);
                  const payBadge = getPaymentBadge(t, isTe);
                  const hasDue = t.balanceDue > 0;
                  return (
                    <article
                      key={t.id}
                      data-testid={`resident-card-${t.id}`}
                      className="pg-card-static flex min-w-0 flex-col gap-2.5 p-3.5 sm:p-4"
                    >
                      {/* Row 1: Room/bed block, Name (truncate, taps for detail bottom sheet), Amount due */}
                      <div className="flex min-w-0 items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            preserveScroll();
                            setDetailTenant(t);
                          }}
                          className="flex min-h-[44px] min-w-0 flex-1 items-center gap-2 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                        >
                          <span className="inline-flex shrink-0 items-center rounded-lg border border-slate-200 bg-slate-100/90 px-2 py-1 font-mono text-xs font-semibold text-slate-800 dark:border-white/15 dark:bg-[#050A14] dark:text-slate-200">
                            {roomBedShort}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-base font-semibold text-slate-900 dark:text-white">
                            {formatTitleCase(t.name)}
                          </span>
                        </button>
                        <span
                          className={`shrink-0 font-mono text-base font-bold tabular-nums ${
                            hasDue
                              ? 'text-rose-600 dark:text-rose-400'
                              : 'text-[#065F46] dark:text-emerald-400'
                          }`}
                        >
                          {formatINR(t.balanceDue)}
                        </span>
                      </div>

                      {/* Row 2: Monthly rent, Unpaid / Part paid / Paid, Moved out if applicable */}
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
                        <span className="min-w-0 font-medium text-slate-700 tabular-nums dark:text-slate-300">
                          {isTe ? 'నెల అద్దె: ' : 'Rent: '}
                          <strong className="font-mono font-semibold text-slate-900 dark:text-white">
                            {t.monthlyRent !== null && t.monthlyRent !== undefined
                              ? `${formatINR(t.monthlyRent)}/mo`
                              : 'Not set'}
                          </strong>
                        </span>
                        <div className="flex shrink-0 flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${payBadge.className}`}
                          >
                            {payBadge.label}
                          </span>
                          {t.status === 'LEFT' && (
                            <span className="inline-flex items-center rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                              {isTe ? 'ఖాళీ చేశారు (Moved out)' : 'Moved out'}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Split Due Badges (Current Month vs Past Months Dues) */}
                      <DueSplitBadges
                        dueBreakdown={t.dueBreakdown}
                        fallbackTotalDue={t.balanceDue}
                        compact
                        onRecordPayment={(invId) => void openRecordPaymentForTenant(t, invId)}
                      />

                      {/* Row 3 (only if due > 0): Quick Cash/UPI + Record payment + WhatsApp reminder */}
                      {hasDue && (
                        <div className="space-y-2 border-t border-slate-100 pt-2.5 dark:border-white/10">
                          {t.openInvoice && (
                            <QuickDeskPayBar
                              compact
                              target={{
                                invoiceId: t.openInvoice.invoiceId,
                                tenantId: t.id,
                                tenantName: t.name,
                                invoiceNumber: t.openInvoice.invoiceNumber,
                                periodLabel: t.openInvoice.periodLabel,
                                balanceDue: t.balanceDue,
                              }}
                              useFifoTenantEndpoint
                              onMoreClick={() => void openRecordPaymentForTenant(t)}
                              onSaved={async (so) => {
                                setSignoffTarget(so);
                                await loadTenants({ keepScroll: true });
                              }}
                            />
                          )}
                          <div className="flex min-w-0 flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => void openRecordPaymentForTenant(t)}
                              className="pg-btn-primary min-h-[44px] min-w-[132px] flex-1 px-3 py-2 text-sm"
                            >
                              <IndianRupee className="h-4 w-4 shrink-0" aria-hidden="true" />
                              <span>{isTe ? 'చెల్లింపు నమోదు' : 'Record payment'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => openWhatsappForTenant(t)}
                              className="pg-btn-secondary min-h-[44px] min-w-[144px] flex-1 px-3 py-2 text-sm"
                            >
                              <MessageCircle className="h-4 w-4 shrink-0 text-[#065F46] dark:text-emerald-400" aria-hidden="true" />
                              <span>{isTe ? 'WhatsApp రిమైండర్' : 'WhatsApp reminder'}</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>

              {/* Desktop Table (>= 1100px container width) */}
              <div className="pg-card-static hidden min-w-0 overflow-x-auto @[1100px]:block">
                <table className="w-full border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-slate-200/80 bg-slate-50/80 text-xs font-semibold uppercase tracking-wider text-slate-500 dark:border-slate-800 dark:bg-[#050A14]/80 dark:text-slate-400">
                      <th className="px-4 py-3">{isTe ? 'నివాసి' : 'Resident'}</th>
                      <th className="px-4 py-3">{isTe ? 'గది & బెడ్' : 'Room & Bed'}</th>
                      <th className="px-4 py-3">{isTe ? 'నెల అద్దె' : 'Monthly Rent'}</th>
                      <th className="px-4 py-3">{isTe ? 'బాకీ & స్థితి' : 'Due & Status'}</th>
                      <th className="px-4 py-3 text-right">{isTe ? 'చర్యలు' : 'Actions'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {tenants.map((t) => {
                      const payBadge = getPaymentBadge(t, isTe);
                      const hasDue = t.balanceDue > 0;
                      const roomBedDisplay =
                        t.recordSource === 'HISTORICAL_IMPORT'
                          ? t.historicalRoomNumber || formatBedLabel(t.historicalBedLabel)
                          : formatRoomBedText(t.roomNumber, t.bedLabel);
                      return (
                        <tr key={`row-${t.id}`} className="transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                          <td className="px-4 py-3.5">
                            <button
                              type="button"
                              onClick={() => {
                                preserveScroll();
                                setDetailTenant(t);
                              }}
                              className="inline-flex min-h-[44px] flex-col items-start justify-center text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500"
                            >
                              <span className="font-semibold text-slate-900 hover:text-[#065F46] dark:text-white dark:hover:text-emerald-400">
                                {formatTitleCase(t.name)}
                              </span>
                              <span className="text-xs text-slate-500 dark:text-slate-400">
                                {t.phone ? formatIndianPhone(t.phone) : t.email || 'No contact'} ·{' '}
                                {t.companyOrCollege || t.occupation}
                              </span>
                            </button>
                          </td>
                          <td className="px-4 py-3.5">
                            <p className="font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                              {roomBedDisplay}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400">{t.propertyName}</p>
                          </td>
                          <td className="px-4 py-3.5 font-mono text-sm font-medium tabular-nums">
                            {t.monthlyRent !== null && t.monthlyRent !== undefined
                              ? formatINR(t.monthlyRent)
                              : 'Not set'}
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`font-mono text-sm font-bold tabular-nums ${
                                  hasDue ? 'text-rose-600 dark:text-rose-400' : 'text-[#065F46] dark:text-emerald-400'
                                }`}
                              >
                                {formatINR(t.balanceDue)}
                              </span>
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${payBadge.className}`}
                              >
                                {payBadge.label}
                              </span>
                              {t.status === 'LEFT' && (
                                <span className="inline-flex rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                  Moved out
                                </span>
                              )}
                            </div>
                            <div className="mt-1.5">
                              <DueSplitBadges
                                dueBreakdown={t.dueBreakdown}
                                fallbackTotalDue={t.balanceDue}
                                compact
                                onRecordPayment={(invId) => void openRecordPaymentForTenant(t, invId)}
                              />
                            </div>
                          </td>
                          <td className="px-4 py-3.5">
                            <div className="flex flex-wrap items-center justify-end gap-2">
                              {hasDue && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void openRecordPaymentForTenant(t)}
                                    className="pg-btn-primary min-h-[44px] px-3 text-xs"
                                  >
                                    Record payment
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => openWhatsappForTenant(t)}
                                    className="pg-btn-secondary min-h-[44px] px-3 text-xs"
                                  >
                                    WhatsApp reminder
                                  </button>
                                </>
                              )}
                              <Link
                                to={`/dashboard/tenants/${t.id}?edit=1`}
                                className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-200 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                              >
                                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>Edit</span>
                              </Link>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Pagination + Mobile CSV Export Utility */}
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-xs font-medium tabular-nums text-slate-600 dark:text-slate-400">
                  Showing {tenants.length} of {totalTenants} residents
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleDownloadCsv()}
                    disabled={exportingCsv || totalTenants === 0}
                    className="pg-btn-secondary min-h-[44px] px-3 text-xs sm:hidden"
                  >
                    <Download className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{exportingCsv ? 'CSV...' : 'CSV'}</span>
                  </button>
                  {totalPages > 1 && (
                    <>
                      <button
                        type="button"
                        disabled={page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        aria-label="Previous residents page"
                        className="pg-btn-secondary min-h-[44px] px-3 text-xs disabled:opacity-40"
                      >
                        <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                        <span>Prev</span>
                      </button>
                      <span className="px-1 font-mono text-xs font-semibold tabular-nums text-slate-700 dark:text-slate-300">
                        {page} / {totalPages}
                      </span>
                      <button
                        type="button"
                        disabled={page >= totalPages}
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        aria-label="Next residents page"
                        className="pg-btn-secondary min-h-[44px] px-3 text-xs disabled:opacity-40"
                      >
                        <span>Next</span>
                        <ChevronRight className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Hostel Filter Bottom Sheet */}
      {hostelSheetOpen && (
        <AccessibleModal
          open
          closeOnBackdropClick
          onClose={() => {
            setHostelSheetOpen(false);
            restoreScrollIfSaved();
          }}
          ariaLabel="Filter by hostel"
        >
          <div className="pg-modal-panel flex max-h-[85dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-white/15 dark:bg-[#0B1220]">
            <div className="flex shrink-0 items-center justify-between border-b border-slate-200 px-4 py-3.5 dark:border-white/10">
              <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                {isTe ? 'హాస్టల్ ఎంచుకోండి' : 'Select Hostel'}
              </h3>
              <button
                type="button"
                aria-label="Close hostel filter"
                onClick={() => {
                  setHostelSheetOpen(false);
                  restoreScrollIfSaved();
                }}
                className="inline-flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                onClick={() => {
                  setPropertyFilter('');
                  setHostelSheetOpen(false);
                  restoreScrollIfSaved();
                }}
                className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left text-sm font-semibold transition-colors ${
                  propertyFilter === ''
                    ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:text-emerald-300'
                    : 'border-slate-200 bg-slate-50 text-slate-800 dark:border-slate-700/80 dark:bg-[#050A14] dark:text-slate-200'
                }`}
              >
                <span>{isTe ? 'అన్ని హాస్టళ్లు (All Hostels)' : 'All Hostels'}</span>
                {propertyFilter === '' && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
              </button>
              {allHistoricalProperties.map((prop) => {
                const selected = propertyFilter === String(prop.id);
                return (
                  <button
                    key={prop.id}
                    type="button"
                    onClick={() => {
                      setPropertyFilter(String(prop.id));
                      setHostelSheetOpen(false);
                      restoreScrollIfSaved();
                    }}
                    className={`flex min-h-[48px] w-full items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-left text-sm font-semibold transition-colors ${
                      selected
                        ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:text-emerald-300'
                        : 'border-slate-200 bg-slate-50 text-slate-800 dark:border-slate-700/80 dark:bg-[#050A14] dark:text-slate-200'
                    }`}
                  >
                    <span className="min-w-0 truncate">
                      {prop.name}
                      {prop.recordStatus === 'ARCHIVED' ? ' (Archived)' : ''}
                    </span>
                    {selected && <Check className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          </div>
        </AccessibleModal>
      )}

      {/* Resident Quick Detail Bottom Sheet (on name tap) */}
      {detailTenant && (
        <AccessibleModal
          open
          closeOnBackdropClick
          onClose={() => {
            setDetailTenant(null);
            restoreScrollIfSaved();
          }}
          ariaLabel={`Resident details for ${detailTenant.name}`}
        >
          {(() => {
            const t = detailTenant;
            const roomBed =
              t.recordSource === 'HISTORICAL_IMPORT'
                ? [t.historicalRoomNumber ? `Room ${t.historicalRoomNumber}` : null, t.historicalBedLabel]
                    .filter(Boolean)
                    .join(' · ') || 'Previous Stay'
                : formatRoomBedText(t.roomNumber, t.bedLabel);
            const hasDue = t.balanceDue > 0;
            const canInvite =
              t.recordSource !== 'HISTORICAL_IMPORT' &&
              (isOwner || user?.role === 'MANAGER') &&
              !t.userId &&
              (t.status === 'ACTIVE' || t.status === 'NOTICE');
            return (
              <div className="pg-modal-panel flex max-h-[90dvh] w-full max-w-md flex-col overflow-hidden rounded-t-3xl border border-slate-200 bg-white shadow-2xl sm:rounded-2xl dark:border-white/15 dark:bg-[#0B1220]">
                <div className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-3.5 dark:border-white/10">
                  <div className="min-w-0">
                    <h3 className="truncate font-display text-lg font-bold text-slate-900 dark:text-white">
                      {formatTitleCase(t.name)}
                    </h3>
                    <p className="mt-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                      {t.propertyName} · <span className="font-mono">{roomBed}</span> · {formatTenantStatus(t.status)}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Close resident details"
                    onClick={() => {
                      setDetailTenant(null);
                      restoreScrollIfSaved();
                    }}
                    className="inline-flex h-11 w-11 min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
                  >
                    <X className="h-5 w-5" aria-hidden="true" />
                  </button>
                </div>

                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4">
                  <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-[#050A14]">
                    <div>
                      <p className="text-xs text-slate-500 dark:text-slate-400">Monthly Rent</p>
                      <p className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
                        {t.monthlyRent !== null && t.monthlyRent !== undefined ? formatINR(t.monthlyRent) : 'Not set'}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-xs text-slate-500 dark:text-slate-400">Amount Due</p>
                      <p
                        className={`mt-0.5 font-mono text-base font-bold tabular-nums ${
                          hasDue ? 'text-rose-600 dark:text-rose-400' : 'text-[#065F46] dark:text-emerald-400'
                        }`}
                      >
                        {formatINR(t.balanceDue)}
                      </p>
                    </div>
                  </div>

                  <dl className="space-y-2.5 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <dt className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                        <Phone className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{isTe ? 'ఫోన్' : 'Phone'}</span>
                      </dt>
                      <dd className="min-w-0 truncate font-mono font-semibold text-slate-900 dark:text-white">
                        {t.phone ? (
                          <a
                            href={`tel:${t.phone.replace(/\D/g, '')}`}
                            className="inline-flex min-h-[44px] items-center text-[#065F46] underline dark:text-emerald-400"
                          >
                            {formatIndianPhone(t.phone)}
                          </a>
                        ) : (
                          'Not provided'
                        )}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                        <Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{isTe ? 'వృత్తి / కాలేజీ' : 'Occupation / College'}</span>
                      </dt>
                      <dd className="min-w-0 truncate text-right font-medium text-slate-900 dark:text-slate-100">
                        {[t.companyOrCollege, t.occupation].filter(Boolean).join(' · ') || '—'}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                        <Calendar className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{isTe ? 'చేరిన తేదీ' : 'Joined date'}</span>
                      </dt>
                      <dd className="font-mono text-sm font-medium text-slate-900 dark:text-slate-100">
                        {formatDateIN(t.joinDate)}
                      </dd>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <dt className="flex items-center gap-2 text-xs font-medium text-slate-500 dark:text-slate-400">
                        <UserCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                        <span>{isTe ? 'అకౌంట్ స్థితి' : 'Account status'}</span>
                      </dt>
                      <dd className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-slate-100">
                        <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                        <span>{formatAccountLinkStatus(t.accountLinkStatus)}</span>
                      </dd>
                    </div>
                  </dl>
                </div>

                <div className="flex shrink-0 flex-wrap gap-2 border-t border-slate-200 bg-white/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-white/10 dark:bg-[#0B1220]/95">
                  <Link
                    to={`/dashboard/tenants/${t.id}?edit=1`}
                    className="pg-btn-secondary min-h-[44px] flex-1 px-3 text-sm"
                  >
                    <Pencil className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{isTe ? 'సవరించు' : 'Edit'}</span>
                  </Link>
                  {canInvite && (
                    <button
                      type="button"
                      disabled={inviteBusyId === t.id}
                      onClick={() => void handleIssueStudentInvite(t)}
                      className="pg-btn-secondary min-h-[44px] flex-1 px-3 text-sm disabled:opacity-50"
                    >
                      <Link2 className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" aria-hidden="true" />
                      <span>{inviteBusyId === t.id ? 'Creating...' : 'Invite Link'}</span>
                    </button>
                  )}
                  <Link
                    to={`/dashboard/tenants/${t.id}`}
                    className="pg-btn-primary min-h-[44px] flex-1 px-3 text-sm"
                  >
                    <span>{isTe ? 'పూర్తి వివరాలు' : 'Full profile'}</span>
                    <ChevronRight className="h-4 w-4 shrink-0" aria-hidden="true" />
                  </Link>
                </div>
              </div>
            );
          })()}
        </AccessibleModal>
      )}

      {/* Record Payment Bottom Sheet (keyboard-safe numeric keypad) */}
      {activePayTarget && (
        <RecordPaymentModal
          target={activePayTarget}
          targets={payTargets.length > 1 ? payTargets : undefined}
          openInvoicesForTenant={payTargets.length > 1 ? payTargets : undefined}
          initialFifoMode={payInitialFifo}
          onSelectTarget={(invoiceId) => {
            const found = payTargets.find((opt) => opt.invoiceId === invoiceId);
            if (found) setActivePayTarget(found);
          }}
          busy={recordingPayment}
          onClose={() => {
            setActivePayTarget(null);
            setPayTargets([]);
            restoreScrollIfSaved();
          }}
          onConfirm={handleConfirmRecordPayment}
        />
      )}

      <DeskSignoffModal
        open={Boolean(signoffTarget)}
        target={signoffTarget}
        onClose={() => setSignoffTarget(null)}
        onCompleted={() => loadTenants({ keepScroll: true })}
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
                  {isTe ? 'నివాసిని చేర్చండి' : 'Add Resident'}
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
                Step {step} of 4 · {step === 1 ? 'Personal Details' : step === 2 ? 'KYC & Emergency Contact (Optional)' : step === 3 ? 'Bed Assignment' : 'Joining Month, Rent & Dues'}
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
                    <label htmlFor="onboard-joining-month" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      {isTe ? 'చేరిన నెల & సంవత్సరం *' : 'Joining Month & Year *'}
                    </label>
                    <input
                      id="onboard-joining-month"
                      type="month"
                      max={currentYm}
                      value={form.joiningMonth}
                      onChange={(e) => {
                        const nextYm = e.target.value || currentYm;
                        const clampedYm = compareYearMonth(nextYm, currentYm) > 0 ? currentYm : nextYm;
                        setForm((prev) => ({
                          ...prev,
                          joiningMonth: clampedYm,
                          joinDate: clampedYm === currentYm ? todayStr : `${clampedYm}-01`,
                          pastDues: prev.pastDues.filter(
                            (p) => compareYearMonth(p.periodMonth, clampedYm) >= 0 && compareYearMonth(p.periodMonth, previousYm) <= 0
                          ),
                          hasPastDues:
                            compareYearMonth(clampedYm, currentYm) < 0 ? prev.hasPastDues : false,
                        }));
                      }}
                      className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      onClick={() => setShowExactJoinDate((v) => !v)}
                      className="mt-1 text-[11px] font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                    >
                      {showExactJoinDate ? 'Hide exact move-in date' : `Exact date: ${form.joinDate}`}
                    </button>
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Monthly Rent (₹) *</label>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1000}
                      value={form.monthlyRent}
                      onChange={(e) => {
                        const nextRent = Number(e.target.value);
                        setForm((prev) => ({
                          ...prev,
                          monthlyRent: nextRent,
                          currentMonthPartialDue:
                            prev.currentMonthStatus === 'PARTIAL' && prev.currentMonthPartialDue === 0
                              ? Math.max(0, nextRent)
                              : prev.currentMonthPartialDue,
                        }));
                      }}
                      className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                  <div className="min-w-0">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">Security Deposit (₹)</label>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      value={form.securityDeposit}
                      onChange={(e) => setForm({ ...form, securityDeposit: Number(e.target.value) })}
                      className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                </div>

                {showExactJoinDate && (
                  <div className="min-w-0">
                    <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                      Exact Move-In Date
                    </label>
                    <input
                      type="date"
                      value={form.joinDate}
                      onChange={(e) => {
                        const val = e.target.value || todayStr;
                        setForm((prev) => ({
                          ...prev,
                          joinDate: val,
                          joiningMonth: val.slice(0, 7),
                        }));
                      }}
                      className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                )}

                {/* Current Month Billing Status */}
                <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5 dark:border-slate-800 dark:bg-slate-950">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-slate-900 dark:text-white">
                        {isTe ? `${formatYearMonthLabel(currentYm)} అద్దె స్థితి` : `Current Month (${formatYearMonthLabel(currentYm)})`}
                      </p>
                      <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                        {isPriorJoining
                          ? `Existing resident status for ${formatYearMonthLabel(currentYm)} — auto-bills from next month.`
                          : `Due date: ${formatDateIN(admissionPreview.dueDate)} (${admissionPreview.isProRata ? `Pro-rata ${admissionPreview.billableDays}/${admissionPreview.totalDaysInMonth}d` : 'Full month'}).`}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        {
                          id: 'UNPAID',
                          title: isTe ? 'చెల్లించలేదు (Unpaid)' : 'Unpaid',
                          sub: formatINR(isPriorJoining ? form.monthlyRent : admissionPreview.amount),
                        },
                        {
                          id: 'PARTIAL',
                          title: isTe ? 'పాక్షిక బాకీ' : 'Partially Paid',
                          sub: 'Enter balance due',
                        },
                        {
                          id: 'PAID',
                          title: isTe ? 'చెల్లించారు (Paid)' : 'Paid',
                          sub: '₹0 due · Next mo auto',
                        },
                        {
                          id: 'START_NEXT_MONTH',
                          title: isTe ? 'వచ్చే నెల నుండి' : 'Start Next Month',
                          sub: 'Skip this month',
                        },
                      ] as const
                    ).map((opt) => {
                      const active = form.currentMonthStatus === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() =>
                            setForm((prev) => ({
                              ...prev,
                              currentMonthStatus: opt.id,
                              currentMonthPartialDue:
                                opt.id === 'PARTIAL' && prev.currentMonthPartialDue <= 0
                                  ? Math.max(1, Math.round(prev.monthlyRent / 2))
                                  : prev.currentMonthPartialDue,
                            }))
                          }
                          className={`flex min-h-[48px] flex-col items-start justify-center rounded-xl border px-3 py-2 text-left transition-colors ${
                            active
                              ? 'border-[#065F46] bg-emerald-500/12 text-[#065F46] dark:border-emerald-400 dark:bg-emerald-500/15 dark:text-emerald-300'
                              : 'border-slate-200 bg-white text-slate-800 hover:border-emerald-500/40 dark:border-slate-800 dark:bg-[#0B1220] dark:text-slate-200'
                          }`}
                        >
                          <span className="text-xs font-semibold">{opt.title}</span>
                          <span className="text-[11px] opacity-80">{opt.sub}</span>
                        </button>
                      );
                    })}
                  </div>

                  {form.currentMonthStatus === 'PARTIAL' && (
                    <div className="min-w-0 pt-1">
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Remaining Unpaid Balance for {formatYearMonthLabel(currentYm)} (₹) *
                      </label>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        value={form.currentMonthPartialDue || ''}
                        onChange={(e) =>
                          setForm({ ...form, currentMonthPartialDue: Math.max(0, Number(e.target.value) || 0) })
                        }
                        placeholder="e.g., 2000"
                        className="mt-1.5 h-11 w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3.5 font-mono text-base text-slate-900 focus:border-emerald-500 focus:outline-none md:text-sm dark:border-slate-700 dark:bg-[#050A14] dark:text-slate-100"
                      />
                    </div>
                  )}
                </div>

                {/* Exception-Based Past Months Dues (only shown if joined before current month) */}
                {isPriorJoining && (
                  <div className="space-y-3 rounded-xl border border-orange-500/30 bg-orange-50/50 p-3.5 dark:border-orange-500/30 dark:bg-[#131822]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-bold text-slate-900 dark:text-white">
                          Any unpaid dues from before {formatYearMonthLabel(currentYm)}?
                        </p>
                        <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                          {form.hasPastDues
                            ? 'Add only months with unpaid balances. All other past months stay paid.'
                            : 'Default: All past months assumed paid (₹0 due).'}
                        </p>
                      </div>
                      <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900">
                        <button
                          type="button"
                          onClick={() => setForm((prev) => ({ ...prev, hasPastDues: false }))}
                          className={`min-h-[32px] rounded-md px-3 py-1 ${
                            !form.hasPastDues
                              ? 'bg-emerald-600 text-white'
                              : 'text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          No (All Paid)
                        </button>
                        <button
                          type="button"
                          onClick={() => setForm((prev) => ({ ...prev, hasPastDues: true }))}
                          className={`min-h-[32px] rounded-md px-3 py-1 ${
                            form.hasPastDues
                              ? 'bg-orange-600 text-white'
                              : 'text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          Yes, Add Dues
                        </button>
                      </div>
                    </div>

                    {form.hasPastDues && (
                      <div className="space-y-3 pt-1">
                        {/* Quick-add chips +1 / +2 / +3 months */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {[1, 2, 3].map((count) => {
                            const available = eligiblePastMonths.slice(-count);
                            if (available.length === 0) return null;
                            return (
                              <button
                                key={count}
                                type="button"
                                onClick={() => {
                                  const existingSet = new Set(form.pastDues.map((p) => p.periodMonth));
                                  const additions = available
                                    .filter((m) => !existingSet.has(m))
                                    .map((m) => ({
                                      periodMonth: m,
                                      dueAmount: Math.max(1000, form.monthlyRent || 6000),
                                      note: '',
                                    }));
                                  if (additions.length === 0) return;
                                  setForm((prev) => ({
                                    ...prev,
                                    pastDues: [...prev.pastDues, ...additions].sort((a, b) =>
                                      compareYearMonth(a.periodMonth, b.periodMonth)
                                    ),
                                  }));
                                }}
                                className="inline-flex min-h-[34px] items-center rounded-lg border border-orange-500/40 bg-white px-2.5 py-1 text-xs font-semibold text-orange-800 hover:bg-orange-500/10 dark:border-orange-500/40 dark:bg-slate-900 dark:text-orange-300"
                              >
                                + Last {count} {count === 1 ? 'month' : 'months'}
                              </button>
                            );
                          })}
                          <button
                            type="button"
                            onClick={() => setPastDueRangeOpen((v) => !v)}
                            className="inline-flex min-h-[34px] items-center rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                          >
                            Bulk range
                          </button>
                        </div>

                        {/* Specific month dropdown */}
                        {unaddedPastMonths.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            <Select
                              aria-label="Select specific past month"
                              value={specificPastMonth}
                              onChange={(e) => {
                                const ym = e.target.value;
                                if (!ym) return;
                                setForm((prev) => ({
                                  ...prev,
                                  pastDues: [
                                    ...prev.pastDues,
                                    {
                                      periodMonth: ym,
                                      dueAmount: Math.max(1000, prev.monthlyRent || 6000),
                                      note: '',
                                    },
                                  ].sort((a, b) => compareYearMonth(a.periodMonth, b.periodMonth)),
                                }));
                                setSpecificPastMonth('');
                              }}
                              className="min-h-[40px] min-w-0 flex-1 rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                            >
                              <option value="">+ Add specific month...</option>
                              {[...unaddedPastMonths].reverse().map((m) => (
                                <option key={m} value={m}>
                                  {formatYearMonthLabel(m)}
                                </option>
                              ))}
                            </Select>
                          </div>
                        )}

                        {pastDueRangeOpen && eligiblePastMonths.length > 0 && (
                          <div className="flex flex-wrap items-end gap-2 rounded-xl border border-slate-200 bg-white/80 p-2.5 text-xs dark:border-slate-700 dark:bg-slate-900/80">
                            <div className="min-w-[110px] flex-1">
                              <label className="block text-[11px] text-slate-500">From</label>
                              <Select
                                value={pastDueRangeFrom || eligiblePastMonths[0] || ''}
                                onChange={(e) => setPastDueRangeFrom(e.target.value)}
                                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                              >
                                {eligiblePastMonths.map((m) => (
                                  <option key={m} value={m}>{formatYearMonthLabel(m)}</option>
                                ))}
                              </Select>
                            </div>
                            <div className="min-w-[110px] flex-1">
                              <label className="block text-[11px] text-slate-500">To</label>
                              <Select
                                value={pastDueRangeTo || previousYm}
                                onChange={(e) => setPastDueRangeTo(e.target.value)}
                                className="mt-1 h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                              >
                                {eligiblePastMonths.map((m) => (
                                  <option key={m} value={m}>{formatYearMonthLabel(m)}</option>
                                ))}
                              </Select>
                            </div>
                            <button
                              type="button"
                              onClick={() => {
                                const fromYm = pastDueRangeFrom || eligiblePastMonths[0]!;
                                const toYm = pastDueRangeTo || previousYm;
                                const monthsInRange = listYearMonthsRange(fromYm, toYm).filter((m) =>
                                  eligiblePastMonths.includes(m)
                                );
                                const existingSet = new Set(form.pastDues.map((p) => p.periodMonth));
                                const additions = monthsInRange
                                  .filter((m) => !existingSet.has(m))
                                  .map((m) => ({
                                    periodMonth: m,
                                    dueAmount: Math.max(1000, form.monthlyRent || 6000),
                                    note: '',
                                  }));
                                setForm((prev) => ({
                                  ...prev,
                                  pastDues: [...prev.pastDues, ...additions].sort((a, b) =>
                                    compareYearMonth(a.periodMonth, b.periodMonth)
                                  ),
                                }));
                                setPastDueRangeOpen(false);
                              }}
                              className="inline-flex h-9 items-center rounded-lg bg-orange-600 px-3 font-semibold text-white hover:bg-orange-500"
                            >
                              Add Range
                            </button>
                          </div>
                        )}

                        {form.pastDues.length > 0 && (
                          <div className="space-y-2">
                            {form.pastDues.map((item) => (
                              <div
                                key={item.periodMonth}
                                className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-[#0B1220]"
                              >
                                <span className="min-w-[82px] text-xs font-semibold text-slate-900 dark:text-white">
                                  {formatYearMonthLabel(item.periodMonth)}
                                </span>
                                <div className="flex min-w-[110px] flex-1 items-center gap-1">
                                  <span className="text-xs text-slate-500">₹</span>
                                  <input
                                    type="number"
                                    inputMode="numeric"
                                    min={1}
                                    value={item.dueAmount || ''}
                                    aria-label={`Due amount for ${formatYearMonthLabel(item.periodMonth)}`}
                                    onChange={(e) => {
                                      const val = Math.max(0, Number(e.target.value) || 0);
                                      setForm((prev) => ({
                                        ...prev,
                                        pastDues: prev.pastDues.map((p) =>
                                          p.periodMonth === item.periodMonth ? { ...p, dueAmount: val } : p
                                        ),
                                      }));
                                    }}
                                    className="h-9 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                                  />
                                </div>
                                <input
                                  type="text"
                                  placeholder="Note (opt)"
                                  value={item.note}
                                  onChange={(e) => {
                                    const noteVal = e.target.value;
                                    setForm((prev) => ({
                                      ...prev,
                                      pastDues: prev.pastDues.map((p) =>
                                        p.periodMonth === item.periodMonth ? { ...p, note: noteVal } : p
                                      ),
                                    }));
                                  }}
                                  className="h-9 min-w-[100px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-800 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                                />
                                <button
                                  type="button"
                                  aria-label={`Remove ${formatYearMonthLabel(item.periodMonth)}`}
                                  onClick={() =>
                                    setForm((prev) => ({
                                      ...prev,
                                      pastDues: prev.pastDues.filter((p) => p.periodMonth !== item.periodMonth),
                                    }))
                                  }
                                  className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-500/10 hover:text-rose-500"
                                >
                                  <X className="h-4 w-4" />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Live Summary Strip */}
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs dark:border-emerald-500/30 dark:bg-emerald-950/25">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-emerald-950 dark:text-emerald-200">
                      Summary · {formatYearMonthLabel(currentYm)} ({formatINR(currentMonthEstimatedDue)})
                      {pastMonthsEstimatedTotal > 0 ? ` + Past (${formatINR(pastMonthsEstimatedTotal)})` : ''}
                    </span>
                    <span className="font-mono text-sm font-bold text-emerald-900 dark:text-emerald-300">
                      Total Due: {formatINR(currentMonthEstimatedDue + pastMonthsEstimatedTotal)}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-emerald-900/80 dark:text-emerald-200/80">
                    {isPriorJoining || pastMonthsEstimatedTotal > 0
                      ? 'Book migration mode: zero WhatsApp or email alerts will be sent on save.'
                      : 'Regular check-in: billing stays idempotent per month with automatic next-month continuity.'}
                  </p>
                </div>

                {!isPriorJoining && (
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
                <div className="flex flex-1 flex-wrap items-center justify-end gap-2 md:flex-none">
                  <button
                    type="button"
                    onClick={() => void handleOnboardSubmit({ saveAndAddNext: true })}
                    disabled={submitting || !form.bedId}
                    className="pg-btn-secondary h-11 min-h-[44px] flex-1 px-4 py-2 text-xs font-semibold disabled:opacity-50 md:flex-none"
                  >
                    {submitting ? 'Saving...' : 'Save & Add Next'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleOnboardSubmit({ saveAndAddNext: false })}
                    disabled={submitting || !form.bedId}
                    className="pg-btn-primary h-11 min-h-[44px] flex-1 px-5 py-2 text-sm disabled:opacity-50 md:flex-none"
                  >
                    {submitting ? 'Saving...' : isTe ? 'విద్యార్థిని సేవ్ చేయండి' : 'Save Resident'}
                  </button>
                </div>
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
            {(inviteModalData.phone || inviteModalData.email) && (
              <p className="mt-1 font-mono text-xs text-slate-500 dark:text-slate-400">
                {[inviteModalData.phone ? `+91 ${inviteModalData.phone}` : null, inviteModalData.email || null]
                  .filter(Boolean)
                  .join(' · ')}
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
                {inviteModalData.whatsappShareUrl && (
                  <a
                    href={inviteModalData.whatsappShareUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex min-h-[38px] w-full items-center justify-center gap-1.5 rounded-lg border border-emerald-500/40 bg-white px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-50 dark:border-emerald-500/35 dark:bg-slate-900 dark:text-emerald-400"
                  >
                    <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Share on WhatsApp</span>
                  </a>
                )}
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

      {bulkInviteOpen && (
        <BulkInviteModal
          propertyId={propertyFilter ? Number(propertyFilter) : undefined}
          propertyName={selectedPropertyName}
          onClose={() => {
            setBulkInviteOpen(false);
            restoreScrollIfSaved();
          }}
          onComplete={async () => {
            await loadTenants();
          }}
        />
      )}

      <SelfRegistrationLinkModal
        open={selfRegOpen}
        onClose={() => {
          setSelfRegOpen(false);
          restoreScrollIfSaved();
        }}
        properties={properties}
        initialPropertyId={propertyFilter ? Number(propertyFilter) : undefined}
      />

      {whatsappTarget && (
        <SendManualWhatsappModal
          target={whatsappTarget}
          onClose={() => {
            setWhatsappTarget(null);
            restoreScrollIfSaved();
          }}
        />
      )}
    </DashboardLayout>
  );
}
