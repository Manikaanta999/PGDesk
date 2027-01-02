import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Archive,
  ArrowRightLeft,
  BedDouble,
  BookmarkCheck,
  Building2,
  CheckCircle2,
  Copy,
  ExternalLink,
  Film,
  Globe,
  History,
  ImagePlus,
  IndianRupee,
  Layers,
  LogOut,
  MapPin,
  Pencil,
  Phone,
  Plus,
  RotateCcw,
  Shield,
  Trash2,
  UserPlus,
  Wrench,
  X,
} from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { BulkRoomSetupModal } from '../../components/properties/BulkRoomSetupModal';
import { ExactLocationPinField } from '../../components/properties/ExactLocationPinField';
import { HostelAmenitiesRulesEditor } from '../../components/properties/HostelAmenitiesRulesEditor';
import { HostelMediaEditor } from '../../components/properties/HostelMediaEditor';
import { RearrangeRoomBedsModal } from '../../components/properties/RearrangeRoomBedsModal';
import { ShiftOrSwapBedModal } from '../../components/properties/ShiftOrSwapBedModal';
import { VisualBedMapSection } from '../../components/properties/VisualBedMapSection';
import {
  detectRoomFloorMismatch,
  MANAGEMENT_PURPOSES,
  type ManagementPurpose,
} from '../../lib/bulkRoomWizard';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { DuplicateConflictBanner } from '../../components/ui/DuplicateConflictBanner';
import {
  normalizeFrontendText,
  parseDuplicateConflict,
  useSubmissionLock,
  type DuplicateConflictInfo,
} from '../../lib/duplicateProtection';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { EmptyState } from '../../components/ui/EmptyState';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { PageSkeleton } from '../../components/ui/PageSkeleton';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { getBedMapCopy } from '../../lib/bedMapCopy';
import { extractCoordinatesFromMapUrl } from '../../lib/geoRanking';
import { computePublicListingReadiness } from '../../lib/propertyMedia';
import {
  buildBedStatusBreakdown,
  formatBedStatus,
  formatGenderType,
  formatTenantStatus,
} from '../../lib/dashboardHelpers';
import { formatDateIN, formatIndianPhone, formatINR, formatTitleCase } from '../../lib/format';

function incrementRoomNumber(roomNumber: string): string {
  const trimmed = roomNumber.trim();
  const match = trimmed.match(/^(.*?)(\d+)$/);
  if (!match) return trimmed ? `${trimmed}-2` : '102';
  const prefix = match[1] ?? '';
  const numStr = match[2] ?? '101';
  const nextNum = String(Number(numStr) + 1).padStart(numStr.length, '0');
  return `${prefix}${nextNum}`;
}

function extractPincodeFromAddress(address: string): string {
  const match = String(address || '').match(/\b([1-9]\d{5})\b/);
  return match ? match[1] : '';
}

function mergeAddressWithPincode(address: string, pincode: string): string {
  const cleanAddress = address.trim();
  const cleanPin = pincode.replace(/\D/g, '').slice(0, 6);
  if (!cleanPin) return cleanAddress;
  if (!cleanAddress) return cleanPin;
  if (cleanAddress.includes(cleanPin)) return cleanAddress;
  return `${cleanAddress}, ${cleanPin}`;
}

interface PropertyItem {
  id: number;
  name: string;
  slug: string;
  address: string;
  locality: string;
  city: string;
  latitude?: number | null;
  longitude?: number | null;
  nearbyLandmarks?: string[];
  roomPricingSummary?: Array<{
    sharingType: 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM';
    monthlyRent: number;
    acAvailable: boolean;
    vacantBeds?: number;
  }>;
  genderType: 'BOYS' | 'GIRLS' | 'COED';
  billingMode: 'FIXED_1ST' | 'JOIN_DATE';
  billingDay: number;
  contactName: string;
  contactPhone: string;
  socialLinks?: {
    instagramUrl: string;
    facebookUrl: string;
    youtubeUrl: string;
  };
  manualVacantBeds?: number | null;
  description: string;
  amenities?: string[];
  rules?: string[];
  photos?: string[];
  videos?: string[];
  roomSummary?: Array<{
    roomType: string;
    minRent?: number;
    rentPerBed?: number;
    acAvailable?: boolean;
    isAc?: boolean;
    hasNonAc?: boolean;
    vacantBeds: number;
    totalBeds: number;
  }>;
  isPublic: boolean;
  recordStatus?: 'ACTIVE' | 'ARCHIVED';
  listingOrigin?: string;
  ownerClaimStatus?: string;
  ownerConfiguredAt?: string | null;
  automationEnabled: boolean;
  stats: {
    totalRooms: number;
    rentableRooms?: number;
    managementRoomsCount?: number;
    totalBeds: number;
    occupiedBeds: number;
    vacantBeds: number;
    reservedBeds: number;
    maintenanceBeds: number;
    historicalStayCount?: number;
  };
}

interface BedMapBed {
  id: number;
  roomId: number;
  bedLabel: string;
  status: 'VACANT' | 'OCCUPIED' | 'RESERVED' | 'MAINTENANCE';
  effectiveRent: number;
  monthlyRentOverride: number | null;
  notes: string | null;
  tenant: {
    id: number;
    name: string;
    phone: string | null;
    status: string;
    monthlyRent: number;
    joinDate: string;
    leaveDate: string | null;
  } | null;
}

interface BedMapRoom {
  id: number;
  floorId?: number;
  roomNumber: string;
  roomType: 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM';
  roomCategory?: 'RENTABLE' | 'MANAGEMENT';
  managementPurpose?: ManagementPurpose | null;
  managementNote?: string | null;
  isAc: boolean;
  attachedBath: boolean;
  rentPerBed: number;
  capacity: number;
  occupiedBeds: number;
  availableBeds: number;
  beds: BedMapBed[];
}

interface BedMapFloor {
  id: number;
  name: string;
  floorNumber: number;
  rooms: BedMapRoom[];
}

export function PropertiesPage() {
  const { user, organization } = useAuth();
  const { language, tHeading } = useLanguage();
  const bedMapCopy = getBedMapCopy(language);
  const { showToast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [properties, setProperties] = useState<PropertyItem[]>([]);
  const [archivedProperties, setArchivedProperties] = useState<PropertyItem[]>([]);
  const [activePropId, setActivePropId] = useState<number | null>(null);
  const [showAddArchivedProp, setShowAddArchivedProp] = useState(false);
  const [archivedForm, setArchivedForm] = useState({
    name: '',
    city: 'Guntur',
    locality: '',
    address: '',
    genderType: 'COED' as 'BOYS' | 'GIRLS' | 'COED',
    description: '',
  });
  const [savingArchivedProp, setSavingArchivedProp] = useState(false);
  const [archiveTarget, setArchiveTarget] = useState<PropertyItem | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [floors, setFloors] = useState<BedMapFloor[]>([]);
  const [showHostelOverviewCards, setShowHostelOverviewCards] = useState(
    () => searchParams.get('tab') !== 'rooms'
  );
  const [loading, setLoading] = useState(true);
  const [selectedBed, setSelectedBed] = useState<{ bed: BedMapBed; room: BedMapRoom } | null>(null);
  const [bedNotesDraft, setBedNotesDraft] = useState('');
  const [updatingBedId, setUpdatingBedId] = useState<number | null>(null);
  const [restoringPropId, setRestoringPropId] = useState<number | null>(null);
  const [propConflict, setPropConflict] = useState<DuplicateConflictInfo | null>(null);
  const [floorConflict, setFloorConflict] = useState<DuplicateConflictInfo | null>(null);
  const [roomConflict, setRoomConflict] = useState<DuplicateConflictInfo | null>(null);
  const createPropLock = useSubmissionLock('prop');
  const addFloorLock = useSubmissionLock('floor');
  const addRoomLock = useSubmissionLock('room');
  const bedStatusRef = useRef(false);
  const restorePropRef = useRef(false);

  // Create Hostel Modal
  const [showAddProp, setShowAddProp] = useState(false);
  const [propForm, setPropForm] = useState({
    name: '',
    address: '',
    pincode: '',
    locality: '',
    city: 'Guntur',
    latitude: '',
    longitude: '',
    nearbyLandmarksText: '',
    genderType: 'BOYS' as 'BOYS' | 'GIRLS' | 'COED',
    contactName: '',
    contactPhone: '',
    instagramUrl: '',
    facebookUrl: '',
    youtubeUrl: '',
    manualVacantBeds: null as number | null,
    billingMode: 'FIXED_1ST' as 'FIXED_1ST' | 'JOIN_DATE',
    billingDay: 1,
    description: '',
    amenities: ['High-Speed Wi-Fi', 'Housekeeping', 'CCTV Security', 'Power Backup'] as string[],
    rules: ['30-day prior move-out notice required.'] as string[],
    photos: [] as string[],
    videos: [] as string[],
  });

  // Edit Hostel Modal
  const [editingProp, setEditingProp] = useState<PropertyItem | null>(null);
  const [editPropForm, setEditPropForm] = useState({
    name: '',
    address: '',
    pincode: '',
    locality: '',
    city: '',
    latitude: '',
    longitude: '',
    nearbyLandmarksText: '',
    doubleSharingRent: '',
    tripleSharingRent: '',
    genderType: 'BOYS' as 'BOYS' | 'GIRLS' | 'COED',
    contactName: '',
    contactPhone: '',
    instagramUrl: '',
    facebookUrl: '',
    youtubeUrl: '',
    manualVacantBeds: null as number | null,
    billingMode: 'FIXED_1ST' as 'FIXED_1ST' | 'JOIN_DATE',
    billingDay: 1,
    isPublic: true,
    description: '',
    amenities: [] as string[],
    rules: [] as string[],
    photos: [] as string[],
    videos: [] as string[],
  });
  const [savingPropEdit, setSavingPropEdit] = useState(false);
  const [togglingPublicId, setTogglingPublicId] = useState<number | null>(null);
  const isListingOnly = organization?.accountTier === 'LISTING_ONLY';

  // Add Floor & Add Room Modals
  const [showAddFloor, setShowAddFloor] = useState(false);
  const [floorForm, setFloorForm] = useState({ name: '', floorNumber: 1 });

  const [showAddRoom, setShowAddRoom] = useState(false);
  const [showBulkAddModal, setShowBulkAddModal] = useState(false);
  const [roomForm, setRoomForm] = useState({
    floorId: 0,
    roomNumber: '',
    roomType: 'DOUBLE' as 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM',
    roomCategory: 'RENTABLE' as 'RENTABLE' | 'MANAGEMENT',
    managementPurpose: 'OWNER_STAY' as ManagementPurpose,
    managementNote: '',
    isAc: true,
    attachedBath: true,
    rentPerBed: 6000,
    bedCount: 2,
  });

  // Edit existing room attributes (AC/Non-AC, room number, rent, sharing type, or management purpose)
  const [editingRoom, setEditingRoom] = useState<BedMapRoom | null>(null);
  const [editRoomForm, setEditRoomForm] = useState({
    floorId: 0,
    roomNumber: '',
    roomType: 'DOUBLE' as 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM',
    managementPurpose: 'OWNER_STAY' as ManagementPurpose,
    managementNote: '',
    isAc: true,
    attachedBath: true,
    rentPerBed: 6000,
  });
  const [savingRoomEdit, setSavingRoomEdit] = useState(false);
  const [confirmAddFloorMismatch, setConfirmAddFloorMismatch] = useState(false);
  const [confirmEditFloorMismatch, setConfirmEditFloorMismatch] = useState(false);

  // Convert between Rentable and Management room categories
  const [convertRoomTarget, setConvertRoomTarget] = useState<BedMapRoom | null>(null);
  const [convertSharing, setConvertSharing] = useState<number>(4);
  const [convertRent, setConvertRent] = useState<number>(6000);
  const [convertPurpose, setConvertPurpose] = useState<ManagementPurpose>('OWNER_STAY');
  const [convertNote, setConvertNote] = useState<string>('');
  const [convertingRoom, setConvertingRoom] = useState<boolean>(false);
  const [shiftSwapTarget, setShiftSwapTarget] = useState<{
    bed: BedMapBed;
    room: BedMapRoom;
    tenant: NonNullable<BedMapBed['tenant']>;
  } | null>(null);
  const [rearrangeRoomTarget, setRearrangeRoomTarget] = useState<BedMapRoom | null>(null);

  // Configure existing room capacity
  const [capacityRoom, setCapacityRoom] = useState<BedMapRoom | null>(null);
  const [capacityDraft, setCapacityDraft] = useState(1);
  const [savingCapacity, setSavingCapacity] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<PropertyItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadProperties = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiFetch<{ properties: PropertyItem[]; archivedProperties?: PropertyItem[] }>('/api/properties');
      setProperties(res.properties);
      setArchivedProperties(res.archivedProperties ?? []);
      if (res.properties.length > 0 && !activePropId) {
        setActivePropId(res.properties[0].id);
      }
    } catch (err: any) {
      const msg = err.message || 'Failed to load hostels';
      setLoadError(msg);
      showToast(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [activePropId, showToast]);

  const loadBedMap = useCallback(async (propId: number) => {
    try {
      const res = await apiFetch<{ floors: BedMapFloor[] }>(`/api/properties/${propId}/bed-map`);
      setFloors(res.floors);
      if (res.floors.length > 0) {
        setRoomForm((rf) => ({
          ...rf,
          floorId: res.floors.some((f) => f.id === rf.floorId) ? rf.floorId : res.floors[0].id,
        }));
      }
    } catch (err: any) {
      const msg = err.message || 'Failed to load rooms and beds';
      setLoadError(msg);
      showToast(msg, 'error');
    }
  }, [showToast]);

  useEffect(() => {
    loadProperties();
  }, [loadProperties]);

  useEffect(() => {
    if (activePropId) {
      loadBedMap(activePropId);
    }
  }, [activePropId, loadBedMap]);

  useEffect(() => {
    if (searchParams.get('tab') === 'rooms' && !loading) {
      const el = document.getElementById('bed-map');
      if (el && typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  }, [searchParams, loading, activePropId]);

  const activeProperty = properties.find((p) => p.id === activePropId) || null;

  const openEditProperty = useCallback((p: PropertyItem) => {
    setEditingProp(p);
    setEditPropForm({
      name: p.name,
      address: p.address,
      pincode: extractPincodeFromAddress(p.address),
      locality: p.locality,
      city: p.city,
      latitude: p.latitude != null ? String(p.latitude) : '',
      longitude: p.longitude != null ? String(p.longitude) : '',
      nearbyLandmarksText: Array.isArray(p.nearbyLandmarks) ? p.nearbyLandmarks.join(', ') : '',
      doubleSharingRent:
        p.roomPricingSummary?.find((r) => r.sharingType === 'DOUBLE')?.monthlyRent?.toString() ?? '',
      tripleSharingRent:
        p.roomPricingSummary?.find((r) => r.sharingType === 'TRIPLE')?.monthlyRent?.toString() ?? '',
      genderType: p.genderType,
      contactName: p.contactName,
      contactPhone: p.contactPhone,
      instagramUrl: p.socialLinks?.instagramUrl ?? '',
      facebookUrl: p.socialLinks?.facebookUrl ?? '',
      youtubeUrl: p.socialLinks?.youtubeUrl ?? '',
      manualVacantBeds: p.manualVacantBeds ?? null,
      billingMode: p.billingMode,
      billingDay: p.billingDay,
      isPublic: p.isPublic,
      description: p.description || '',
      amenities: Array.isArray(p.amenities) ? p.amenities : [],
      rules: Array.isArray(p.rules) ? p.rules : [],
      photos: Array.isArray(p.photos) ? p.photos : [],
      videos: Array.isArray(p.videos) ? p.videos : [],
    });
  }, []);

  useEffect(() => {
    if (loading) return;
    const editParam = searchParams.get('edit');
    const editPublicParam = searchParams.get('editPublic');
    const createParam = searchParams.get('create');

    if (editParam || editPublicParam) {
      const targetId = editParam ? Number(editParam) : null;
      const targetProp =
        (targetId ? properties.find((p) => p.id === targetId) : null) ??
        properties.find((p) => p.id === activePropId) ??
        properties[0] ??
        null;
      if (targetProp) {
        setActivePropId(targetProp.id);
        openEditProperty(targetProp);
      }
      const next = new URLSearchParams(searchParams);
      next.delete('edit');
      next.delete('editPublic');
      setSearchParams(next, { replace: true });
    } else if (createParam) {
      setShowAddProp(true);
      const next = new URLSearchParams(searchParams);
      next.delete('create');
      setSearchParams(next, { replace: true });
    }
  }, [activePropId, loading, openEditProperty, properties, searchParams, setSearchParams]);

  const handleCopyShareLink = async (prop: PropertyItem) => {
    const url =
      typeof window !== 'undefined' && window.location?.origin
        ? `${window.location.origin}/pg/${prop.slug}`
        : `https://pgmantra.in/pg/${prop.slug}`;
    try {
      await navigator.clipboard?.writeText(url);
      showToast(`Copied public link for "${prop.name}" — ready to share on WhatsApp!`);
    } catch {
      showToast(`Public link: ${url}`);
    }
  };

  const handleTogglePublicListing = async (prop: PropertyItem) => {
    if (togglingPublicId === prop.id) return;
    setTogglingPublicId(prop.id);
    const nextState = !prop.isPublic;
    try {
      await apiFetch(`/api/properties/${prop.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isPublic: nextState }),
      });
      showToast(
        nextState
          ? `"${prop.name}" is now visible in public hostel listings.`
          : `"${prop.name}" is now hidden from public listings.`
      );
      await loadProperties();
    } catch (err: any) {
      showToast(err.message || 'Could not update listing visibility', 'error');
    } finally {
      setTogglingPublicId(null);
    }
  };

  const handleSavePropertyEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProp || savingPropEdit) return;
    setSavingPropEdit(true);
    try {
      const landmarks = editPropForm.nearbyLandmarksText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
      const roomPricingSummary = [
        ...(Number(editPropForm.doubleSharingRent) >= 500
          ? [{ sharingType: 'DOUBLE' as const, monthlyRent: Math.round(Number(editPropForm.doubleSharingRent)), acAvailable: true, vacantBeds: 0 }]
          : []),
        ...(Number(editPropForm.tripleSharingRent) >= 500
          ? [{ sharingType: 'TRIPLE' as const, monthlyRent: Math.round(Number(editPropForm.tripleSharingRent)), acAvailable: false, vacantBeds: 0 }]
          : []),
      ];
      await apiFetch(`/api/properties/${editingProp.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editPropForm.name,
          address: mergeAddressWithPincode(editPropForm.address, editPropForm.pincode),
          locality: editPropForm.locality,
          city: editPropForm.city,
          latitude: editPropForm.latitude.trim() ? Number(editPropForm.latitude) : null,
          longitude: editPropForm.longitude.trim() ? Number(editPropForm.longitude) : null,
          nearbyLandmarks: landmarks,
          ...(roomPricingSummary.length > 0 ? { roomPricingSummary } : {}),
          genderType: editPropForm.genderType,
          contactName: editPropForm.contactName,
          contactPhone: editPropForm.contactPhone,
          socialLinks: {
            instagramUrl: editPropForm.instagramUrl.trim(),
            facebookUrl: editPropForm.facebookUrl.trim(),
            youtubeUrl: editPropForm.youtubeUrl.trim(),
          },
          ...(isListingOnly ? { manualVacantBeds: editPropForm.manualVacantBeds } : {}),
          billingMode: editPropForm.billingMode,
          billingDay: editPropForm.billingDay,
          isPublic: editPropForm.isPublic,
          description: editPropForm.description,
          amenities: editPropForm.amenities,
          rules: editPropForm.rules,
          photos: editPropForm.photos,
          videos: editPropForm.videos,
        }),
      });
      showToast(`Updated "${editPropForm.name}"`);
      setEditingProp(null);
      await loadProperties();
    } catch (err: any) {
      showToast(err.message || 'Failed to update hostel', 'error');
    } finally {
      setSavingPropEdit(false);
    }
  };

  const handleCreateProperty = async (e: React.FormEvent) => {
    e.preventDefault();
    setPropConflict(null);
    const localDup = properties.find(
      (p) =>
        normalizeFrontendText(p.name) === normalizeFrontendText(propForm.name) &&
        normalizeFrontendText(p.city) === normalizeFrontendText(propForm.city)
    );
    if (localDup) {
      setPropConflict({
        message: `A hostel named "${localDup.name}" already exists in ${localDup.city}. Please review or edit it instead.`,
        code: 'DUPLICATE_PROPERTY',
        conflictRecord: {
          entityType: 'PROPERTY',
          id: localDup.id,
          label: `${localDup.name} (${localDup.city})`,
        },
      });
      return;
    }

    try {
      await createPropLock.runLocked(async (idempotencyKey) => {
        const landmarks = propForm.nearbyLandmarksText
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 12);
        const res = await apiFetch<{ property: PropertyItem }>('/api/properties', {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({
            idempotencyKey,
            name: propForm.name,
            address: mergeAddressWithPincode(propForm.address, propForm.pincode),
            locality: propForm.locality,
            city: propForm.city,
            latitude: propForm.latitude.trim() ? Number(propForm.latitude) : null,
            longitude: propForm.longitude.trim() ? Number(propForm.longitude) : null,
            nearbyLandmarks: landmarks,
            genderType: propForm.genderType,
            contactName: propForm.contactName,
            contactPhone: propForm.contactPhone,
            socialLinks: {
              instagramUrl: propForm.instagramUrl.trim(),
              facebookUrl: propForm.facebookUrl.trim(),
              youtubeUrl: propForm.youtubeUrl.trim(),
            },
            ...(isListingOnly && propForm.manualVacantBeds !== null
              ? { manualVacantBeds: propForm.manualVacantBeds }
              : {}),
            billingMode: propForm.billingMode,
            billingDay: propForm.billingDay,
            description: propForm.description,
            photos: propForm.photos,
            videos: propForm.videos,
            amenities: propForm.amenities,
            rules: propForm.rules,
          }),
        });
        showToast(`Hostel "${res.property.name}" created`);
        setShowAddProp(false);
        setActivePropId(res.property.id);
        await loadProperties();
      });
    } catch (err: any) {
      const conflict = parseDuplicateConflict(err);
      if (conflict) {
        setPropConflict(conflict);
      } else {
        showToast(err.message || 'Failed to create hostel', 'error');
      }
    }
  };

  const handleAddFloor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePropId) return;
    setFloorConflict(null);
    const localDupFloor = floors.find(
      (f) =>
        f.floorNumber === floorForm.floorNumber ||
        normalizeFrontendText(f.name) === normalizeFrontendText(floorForm.name)
    );
    if (localDupFloor) {
      setFloorConflict({
        message: `Floor "${localDupFloor.name}" (Floor #${localDupFloor.floorNumber}) already exists in this hostel.`,
        code: 'DUPLICATE_FLOOR',
        conflictRecord: { entityType: 'FLOOR', id: localDupFloor.id, label: localDupFloor.name },
      });
      return;
    }

    try {
      await addFloorLock.runLocked(async (idempotencyKey) => {
        await apiFetch(`/api/properties/${activePropId}/floors`, {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({ ...floorForm, idempotencyKey }),
        });
        showToast('Floor added');
        setShowAddFloor(false);
        await loadBedMap(activePropId);
      });
    } catch (err: any) {
      const conflict = parseDuplicateConflict(err);
      if (conflict) {
        setFloorConflict(conflict);
      } else {
        showToast(err.message || 'Failed to add floor', 'error');
      }
    }
  };

  const handleAddRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePropId) return;
    const effectiveFloorId = floors.some((f) => f.id === roomForm.floorId)
      ? roomForm.floorId
      : floors[0]?.id;
    if (!effectiveFloorId) {
      showToast('Please add a floor before adding a room.', 'error');
      return;
    }
    const addMismatch = detectRoomFloorMismatch({
      roomNumber: roomForm.roomNumber,
      selectedFloorId: effectiveFloorId,
      floors,
    });
    if (addMismatch && !confirmAddFloorMismatch) {
      showToast(addMismatch.message, 'error');
      return;
    }
    setRoomConflict(null);
    const localDupRoom = floors
      .flatMap((f) => f.rooms)
      .find((r) => normalizeFrontendText(r.roomNumber) === normalizeFrontendText(roomForm.roomNumber));
    if (localDupRoom) {
      setRoomConflict({
        message: `Room ${localDupRoom.roomNumber} already exists in this hostel. Review or edit that room instead.`,
        code: 'DUPLICATE_ROOM',
        conflictRecord: { entityType: 'ROOM', id: localDupRoom.id, label: `Room ${localDupRoom.roomNumber}` },
      });
      return;
    }

    const isMgmt = roomForm.roomCategory === 'MANAGEMENT';
    try {
      await addRoomLock.runLocked(async (idempotencyKey) => {
        await apiFetch(`/api/properties/${activePropId}/rooms`, {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({
            ...roomForm,
            floorId: effectiveFloorId,
            bedCount: isMgmt ? 0 : roomForm.bedCount,
            rentPerBed: isMgmt ? 0 : roomForm.rentPerBed,
            managementPurpose: isMgmt ? roomForm.managementPurpose : undefined,
            managementNote: isMgmt && roomForm.managementNote.trim() ? roomForm.managementNote.trim() : undefined,
            idempotencyKey,
          }),
        });
        showToast(
          isMgmt
            ? `Management room ${roomForm.roomNumber} added`
            : `Room ${roomForm.roomNumber} and beds added`
        );
        setShowAddRoom(false);
        await Promise.all([loadBedMap(activePropId), loadProperties()]);
      });
    } catch (err: any) {
      const conflict = parseDuplicateConflict(err);
      if (conflict) {
        setRoomConflict(conflict);
      } else {
        showToast(err.message || 'Failed to add room', 'error');
      }
    }
  };

  const handleSaveRoomEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRoom || !activePropId || savingRoomEdit) return;
    const effectiveEditFloorId = editRoomForm.floorId || editingRoom.floorId || 0;
    const editMismatch = effectiveEditFloorId
      ? detectRoomFloorMismatch({
          roomNumber: editRoomForm.roomNumber,
          selectedFloorId: effectiveEditFloorId,
          floors,
        })
      : null;
    if (editMismatch && !confirmEditFloorMismatch) {
      showToast(editMismatch.message, 'error');
      return;
    }
    setSavingRoomEdit(true);
    try {
      const isMgmt = editingRoom.roomCategory === 'MANAGEMENT';
      await apiFetch(`/api/properties/rooms/${editingRoom.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          floorId: effectiveEditFloorId > 0 ? effectiveEditFloorId : undefined,
          roomNumber: editRoomForm.roomNumber,
          roomType: editRoomForm.roomType,
          roomCategory: editingRoom.roomCategory ?? 'RENTABLE',
          managementPurpose: isMgmt ? editRoomForm.managementPurpose : null,
          managementNote: isMgmt ? editRoomForm.managementNote.trim() || null : null,
          isAc: editRoomForm.isAc,
          attachedBath: editRoomForm.attachedBath,
          rentPerBed: isMgmt ? 0 : editRoomForm.rentPerBed,
        }),
      });
      showToast(`Room ${editRoomForm.roomNumber} updated`);
      setEditingRoom(null);
      await Promise.all([loadBedMap(activePropId), loadProperties()]);
    } catch (err: any) {
      showToast(err.message || 'Failed to update room details', 'error');
    } finally {
      setSavingRoomEdit(false);
    }
  };

  const handleConvertRoomCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!convertRoomTarget || !activePropId || convertingRoom) return;
    const isCurrentlyMgmt = convertRoomTarget.roomCategory === 'MANAGEMENT';
    setConvertingRoom(true);
    try {
      await apiFetch(`/api/properties/rooms/${convertRoomTarget.id}/type`, {
        method: 'PATCH',
        body: JSON.stringify(
          isCurrentlyMgmt
            ? {
                roomCategory: 'RENTABLE',
                sharingCapacity: convertSharing,
                defaultMonthlyRent: convertRent,
              }
            : {
                roomCategory: 'MANAGEMENT',
                managementPurpose: convertPurpose,
                managementNote: convertNote.trim() || null,
              }
        ),
      });
      showToast(
        isCurrentlyMgmt
          ? `Room ${convertRoomTarget.roomNumber} converted to Rentable (${convertSharing} beds)`
          : `Room ${convertRoomTarget.roomNumber} marked as Management room`
      );
      setConvertRoomTarget(null);
      await Promise.all([loadBedMap(activePropId), loadProperties()]);
    } catch (err: any) {
      showToast(err.message || 'Failed to convert room category', 'error');
    } finally {
      setConvertingRoom(false);
    }
  };

  const handleSaveRoomCapacity = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!capacityRoom || !activePropId || savingCapacity) return;
    setSavingCapacity(true);
    try {
      await apiFetch(`/api/properties/rooms/${capacityRoom.id}/capacity`, {
        method: 'PATCH',
        body: JSON.stringify({ capacity: capacityDraft }),
      });
      showToast(`Updated capacity for Room ${capacityRoom.roomNumber}`);
      setCapacityRoom(null);
      await Promise.all([loadBedMap(activePropId), loadProperties()]);
    } catch (err: any) {
      showToast(err.message || 'Failed to update room capacity', 'error');
    } finally {
      setSavingCapacity(false);
    }
  };

  const handleBedStatusChange = async (bedId: number, status: BedMapBed['status']) => {
    if (!activePropId || bedStatusRef.current) return;
    bedStatusRef.current = true;
    setUpdatingBedId(bedId);
    try {
      await apiFetch(`/api/properties/beds/${bedId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status, notes: bedNotesDraft || null }),
      });
      showToast(`Bed updated to ${formatBedStatus(status)}`);
      setSelectedBed(null);
      await Promise.all([loadBedMap(activePropId), loadProperties()]);
    } catch (err: any) {
      showToast(err.message || 'Failed to update bed status', 'error');
    } finally {
      bedStatusRef.current = false;
      setUpdatingBedId(null);
    }
  };

  const handleArchiveProperty = async () => {
    if (!archiveTarget) return;
    setArchiving(true);
    try {
      await apiFetch(`/api/properties/${archiveTarget.id}/archive`, { method: 'POST' });
      showToast(`"${archiveTarget.name}" moved to Old / Closed Hostels. Active billing stopped.`);
      if (activePropId === archiveTarget.id) setActivePropId(null);
      setArchiveTarget(null);
      await loadProperties();
    } catch (err: any) {
      showToast(err.message || 'Could not archive hostel', 'error');
    } finally {
      setArchiving(false);
    }
  };

  const handleRestoreProperty = async (prop: PropertyItem) => {
    if (restorePropRef.current) return;
    restorePropRef.current = true;
    setRestoringPropId(prop.id);
    try {
      await apiFetch(`/api/properties/${prop.id}/restore`, { method: 'POST' });
      showToast(`"${prop.name}" restored to Active Hostels`);
      await loadProperties();
    } catch (err: any) {
      showToast(err.message || 'Could not restore hostel', 'error');
    } finally {
      restorePropRef.current = false;
      setRestoringPropId(null);
    }
  };

  const handleCreateArchivedProperty = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingArchivedProp) return;
    setSavingArchivedProp(true);
    try {
      await apiFetch('/api/properties/historical', {
        method: 'POST',
        body: JSON.stringify(archivedForm),
      });
      showToast(`Saved old/closed hostel "${archivedForm.name}" for Historical Logbook.`);
      setShowAddArchivedProp(false);
      setArchivedForm({ name: '', city: 'Guntur', locality: '', address: '', genderType: 'COED', description: '' });
      await loadProperties();
    } catch (err: any) {
      showToast(err.message || 'Could not add old/closed hostel', 'error');
    } finally {
      setSavingArchivedProp(false);
    }
  };

  const handleDeleteProperty = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/properties/${deleteTarget.id}`, { method: 'DELETE' });
      showToast(`Hostel "${deleteTarget.name}" removed`);
      setDeleteTarget(null);
      setActivePropId(null);
      await loadProperties();
    } catch (err: any) {
      showToast(err.message || 'Could not remove hostel', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const isRoomsFocus = searchParams.get('tab') === 'rooms';

  return (
    <DashboardLayout
      title={bedMapCopy.sectionTitle}
      breadcrumb={isRoomsFocus ? undefined : 'Home / Hostels'}
      hideActionsOnMobile
      actions={
        user?.role === 'OWNER' ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAddArchivedProp(true)}
              className="hidden min-h-[38px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap sm:inline-flex dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <History className="h-3.5 w-3.5" />
              <span>Add Old / Closed Hostel</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAddProp(true)}
              className="hidden min-h-[38px] items-center gap-1.5 rounded-lg bg-[#065F46] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] whitespace-nowrap sm:inline-flex"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Hostel</span>
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-4 sm:space-y-6">
        {loadError && (
          <ErrorRetryCard
            title="Could not load hostels &amp; rooms"
            message={loadError}
            onRetry={() => {
              void loadProperties();
              if (activePropId) void loadBedMap(activePropId);
            }}
          />
        )}

        {!showHostelOverviewCards && properties.length > 0 && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-200/80 bg-white/80 px-3.5 py-2 text-xs dark:border-white/10 dark:bg-[#0E1B24]/80">
            <span className="truncate font-medium text-slate-600 dark:text-slate-300">
              Showing {bedMapCopy.sectionTitle} for {activeProperty?.name || properties[0]?.name}
            </span>
            <button
              type="button"
              onClick={() => {
                setShowHostelOverviewCards(true);
                if (searchParams.get('tab') === 'rooms') {
                  setSearchParams((prev) => {
                    const next = new URLSearchParams(prev);
                    next.delete('tab');
                    return next;
                  });
                }
              }}
              className="shrink-0 font-semibold text-[#065F46] hover:underline dark:text-emerald-300"
            >
              Hostel Listing &amp; Cards →
            </button>
          </div>
        )}

        {/* Hostel Summary Cards */}
        {showHostelOverviewCards && (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {loading
            ? (
              <div className="md:col-span-2 lg:col-span-3">
                <PageSkeleton variant="cards" rows={3} label="Loading hostels" />
              </div>
            )
            : properties.length === 0 ? (
              <div className="md:col-span-2 lg:col-span-3">
                <EmptyState
                  icon={<Building2 className="h-5 w-5" />}
                  imageSrc="/images/illustrations/empty-hostel-onboarding.jpg"
                  imageAlt="Replace paper hostel register with digital PG floor and bed management"
                  title="No active hostels yet"
                  description="Add your first hostel or PG property to publish your listing and map floors and beds."
                  action={
                    user?.role === 'OWNER' ? (
                      <button
                        type="button"
                        onClick={() => setShowAddProp(true)}
                        className="pg-btn-primary min-h-[42px] px-4 py-2 text-sm"
                      >
                        <Plus className="h-4 w-4" aria-hidden="true" />
                        <span>Add Hostel</span>
                      </button>
                    ) : undefined
                  }
                />
              </div>
            ) : properties.map((p) => {
                const selected = p.id === activePropId;
                const breakdown = buildBedStatusBreakdown(p.stats);
                return (
                  <div
                    key={p.id}
                    className={`pg-card-static flex flex-col justify-between p-5 transition-colors ${
                      selected
                        ? 'border-[#065F46] ring-2 ring-emerald-500/15 dark:border-emerald-400/70'
                        : 'hover:border-emerald-500/40'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setActivePropId(p.id)}
                        className="min-w-0 flex-1 text-left focus:outline-none"
                      >
                        <p className="font-display text-base font-bold text-slate-900 dark:text-white">
                          {p.name}
                        </p>
                        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                          {formatTitleCase(p.locality)}, {formatTitleCase(p.city)} · {formatGenderType(p.genderType)} ·{' '}
                          {p.billingMode === 'FIXED_1ST' ? '1st Monthly Rent' : 'Join-Date Cycle'}
                        </p>
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        {user?.role === 'OWNER' && (
                          <>
                            <button
                              type="button"
                              onClick={() => setArchiveTarget(p)}
                              aria-label={`Move ${p.name} to Old / Closed Hostels`}
                              title="Move to Old / Closed Hostels (keep history)"
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-amber-50 hover:text-amber-700 dark:hover:bg-amber-950/60"
                            >
                              <Archive className="h-4 w-4" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(p)}
                              aria-label={`Delete ${p.name}`}
                              title="Delete Empty Hostel"
                              className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950/60"
                            >
                              <Trash2 className="h-4 w-4" aria-hidden="true" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>

                    {p.listingOrigin === 'ADMIN_CURATED' && p.ownerClaimStatus !== 'CONFIGURED' && (
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-50/80 px-3 py-2 text-xs text-amber-900 dark:border-amber-700/50 dark:bg-amber-950/35 dark:text-amber-200">
                        <span>
                          Handover pending your configuration: click <strong>Edit Listing &amp; Media</strong> to add your mobile number, Instagram/YouTube pages, and exact vacant beds.
                        </span>
                      </div>
                    )}

                    <div className="mt-4 grid grid-cols-4 gap-2 border-t border-slate-100 pt-3 text-center tabular-nums dark:border-slate-800">
                      <div>
                        <p className="text-[11px] text-slate-500">Rooms</p>
                        <p className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                          {p.stats.totalRooms}
                        </p>
                        {(p.stats.managementRoomsCount ?? 0) > 0 && (
                          <p className="text-[10px] font-medium text-indigo-600 dark:text-indigo-300">
                            {p.stats.managementRoomsCount} Mgmt
                          </p>
                        )}
                      </div>
                      <div>
                        <p className="text-[11px] text-slate-500">Total Beds</p>
                        <p className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                          {p.stats.totalBeds}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-slate-500">Occupied</p>
                        <p className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                          {p.stats.occupiedBeds}
                        </p>
                      </div>
                      <div>
                        <p className="text-[11px] text-slate-500">Empty</p>
                        <p className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-400">
                          {isListingOnly && p.manualVacantBeds != null
                            ? p.manualVacantBeds >= 10
                              ? '10+'
                              : p.manualVacantBeds
                            : p.stats.vacantBeds}
                        </p>
                      </div>
                    </div>
                    <p className="mt-2 text-xs text-slate-500 tabular-nums dark:text-slate-400">
                      {breakdown.summaryText}
                    </p>

                    {(() => {
                      const readiness = computePublicListingReadiness(p);
                      return (
                        <div className="mt-3 space-y-2.5 border-t border-slate-100 pt-3 dark:border-slate-800">
                          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={readiness.isPublic}
                              disabled={togglingPublicId === p.id}
                              onClick={() => void handleTogglePublicListing(p)}
                              title={
                                readiness.isPublic
                                  ? 'Click to hide hostel from public directory'
                                  : 'Click to show hostel in public directory'
                              }
                              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold transition-colors disabled:opacity-60 ${
                                readiness.isPublic
                                  ? 'border-emerald-500/40 bg-emerald-50 text-[#065F46] hover:bg-emerald-100 dark:border-emerald-700/60 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'border-slate-300 bg-slate-100 text-slate-600 hover:bg-slate-200 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                              }`}
                            >
                              <Globe className="h-3 w-3" />
                              <span>
                                {togglingPublicId === p.id
                                  ? 'Updating…'
                                  : readiness.isPublic
                                    ? 'Listing: ON'
                                    : 'Listing: OFF'}
                              </span>
                            </button>
                            <div className="flex flex-wrap items-center gap-2 font-medium text-slate-600 dark:text-slate-300">
                              <span
                                className={`inline-flex items-center gap-1 ${
                                  readiness.hasRealPhotos ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'
                                }`}
                              >
                                <ImagePlus className="h-3 w-3" />
                                {readiness.hasRealPhotos ? `${readiness.realPhotoCount} Photos` : 'Add Photos'}
                              </span>
                              <span
                                className={`inline-flex items-center gap-1 ${
                                  readiness.hasVideo ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400'
                                }`}
                              >
                                <Film className="h-3 w-3" />
                                {readiness.hasVideo ? `${readiness.videoCount} Video` : 'No Video'}
                              </span>
                              <span
                                className={`inline-flex items-center gap-1 ${
                                  readiness.hasExactPin ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'
                                }`}
                              >
                                <MapPin className="h-3 w-3" />
                                {readiness.hasExactPin ? 'Exact Pin' : 'Set GPS Pin'}
                              </span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openEditProperty(p)}
                              className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-emerald-600/35 bg-emerald-50/70 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-100/80 dark:border-emerald-800/70 dark:bg-emerald-950/40 dark:text-emerald-300"
                            >
                              <ImagePlus className="h-3.5 w-3.5" />
                              <span>Edit Listing &amp; Media</span>
                            </button>
                            {p.isPublic && (
                              <>
                                <Link
                                  to={`/pg/${p.slug}`}
                                  target="_blank"
                                  className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  <span>Live Page</span>
                                  <ExternalLink className="h-3 w-3" />
                                </Link>
                                <button
                                  type="button"
                                  onClick={() => void handleCopyShareLink(p)}
                                  aria-label={`Copy share link for ${p.name}`}
                                  className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                                >
                                  <Copy className="h-3 w-3" />
                                  <span>Share</span>
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
        </div>
        )}

        {/* Active Hostel Rooms & Compact Block Bed-Map */}
        {activeProperty && (
          <VisualBedMapSection
            activeProperty={activeProperty}
            allProperties={properties}
            floors={floors}
            canManageHostel={user?.role === 'OWNER'}
            onSelectProperty={(propId) => setActivePropId(propId)}
            onOpenEditHostel={() => openEditProperty(activeProperty)}
            onOpenAddFloor={() => {
              setFloorForm({ name: `Floor ${floors.length + 1}`, floorNumber: floors.length + 1 });
              setShowAddFloor(true);
            }}
            onOpenAddRoom={(preferredFloorId) => {
              const targetFloorId = preferredFloorId ?? floors[0]?.id;
              if (targetFloorId) {
                setRoomForm((rf) => ({ ...rf, floorId: targetFloorId }));
              }
              setConfirmAddFloorMismatch(false);
              setShowAddRoom(true);
            }}
            onOpenBulkAddRooms={() => setShowBulkAddModal(true)}
            onOpenEditRoom={(room) => {
              const resolvedFloorId =
                room.floorId ??
                floors.find((f) => f.rooms.some((r) => r.id === room.id))?.id ??
                floors[0]?.id ??
                0;
              setEditingRoom(room);
              setConfirmEditFloorMismatch(false);
              setEditRoomForm({
                floorId: resolvedFloorId,
                roomNumber: room.roomNumber,
                roomType: room.roomType,
                managementPurpose: (room.managementPurpose as ManagementPurpose) || 'OWNER_STAY',
                managementNote: room.managementNote || '',
                isAc: room.isAc,
                attachedBath: room.attachedBath,
                rentPerBed: room.rentPerBed,
              });
            }}
            onOpenRoomCapacity={(room) => {
              setCapacityRoom(room);
              setCapacityDraft(room.capacity);
            }}
            onOpenRearrangeRoom={(room) => {
              setRearrangeRoomTarget(room);
            }}
            onOpenConvertRoomType={(room) => {
              setConvertRoomTarget(room);
              setConvertPurpose((room.managementPurpose as ManagementPurpose) || 'OWNER_STAY');
              setConvertNote(room.managementNote || '');
              setConvertSharing(Math.max(1, Math.min(6, room.capacity || 4)));
              setConvertRent(room.rentPerBed >= 1000 ? room.rentPerBed : 6000);
            }}
            onSelectBed={(bed, room) => {
              setBedNotesDraft(bed.notes || '');
              setSelectedBed({ bed, room });
            }}
          />
        )}

        {archivedProperties.length > 0 && (
          <section
            id="archived-hostels"
            className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 dark:border-slate-800">
              <div>
                <h2 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                  Old / Closed Hostels (Historical Logbook)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Preserved for historical resident stays and ledger lookup. Excluded from subscription counts and active billing.
                </p>
              </div>
            </div>
            <div className="mt-4 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              {archivedProperties.map((p) => (
                <div
                  key={p.id}
                  className="flex flex-col justify-between rounded-xl border border-slate-200 bg-slate-50/70 p-4 dark:border-slate-800 dark:bg-slate-950/60"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <p className="font-display text-sm font-bold text-slate-900 dark:text-white">{p.name}</p>
                      <span className="shrink-0 rounded-full border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                        Archived · Not billed
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {formatTitleCase(p.locality)}, {formatTitleCase(p.city)} · {p.stats.historicalStayCount ?? 0} previous stays
                    </p>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
                    <Link
                      to={`/dashboard/tenants?historical=1&propertyId=${p.id}`}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#065F46] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#064E3B]"
                    >
                      <Plus className="h-3 w-3" />
                      Add Previous Stay
                    </Link>
                    <Link
                      to={`/dashboard/tenants?propertyId=${p.id}`}
                      className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                    >
                      View Stays
                    </Link>
                    {user?.role === 'OWNER' && (
                      <button
                        type="button"
                        disabled={restoringPropId === p.id}
                        onClick={() => void handleRestoreProperty(p)}
                        className="ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-white disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {restoringPropId === p.id ? 'Restoring...' : 'Restore'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Thumb-Friendly Bed Action Bottom Sheet */}
      {selectedBed && (
        <AccessibleModal
          open
          closeOnBackdropClick
          onClose={() => setSelectedBed(null)}
          ariaLabel={`${selectedBed.bed.bedLabel} · Room ${selectedBed.room.roomNumber}`}
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/65 p-0 backdrop-blur-md focus:outline-none sm:items-center sm:p-4"
        >
          <div className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-t-3xl border border-slate-200 bg-white px-5 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-[#0B1220]">
            <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-slate-300 sm:hidden dark:bg-slate-700" aria-hidden="true" />
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                  {selectedBed.bed.bedLabel} · Room {selectedBed.room.roomNumber}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {selectedBed.room.roomType} · {selectedBed.room.isAc ? 'AC' : 'Non-AC'} ·{' '}
                  {formatINR(selectedBed.bed.effectiveRent)}/month
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedBed(null)}
                aria-label="Close bed details"
                title="Close"
                className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {selectedBed.bed.tenant ? (
              <div className="mt-4 space-y-4">
                <div className="space-y-1.5 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm dark:border-white/10 dark:bg-[#071118]">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-display font-bold text-slate-900 dark:text-white">
                      {formatTitleCase(selectedBed.bed.tenant.name)}
                    </p>
                    <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-[#065F46] dark:text-emerald-300">
                      {formatTenantStatus(selectedBed.bed.tenant.status)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    {formatIndianPhone(selectedBed.bed.tenant.phone) || 'No phone saved'} ·{' '}
                    {formatINR(selectedBed.bed.tenant.monthlyRent)}/mo
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Joined {formatDateIN(selectedBed.bed.tenant.joinDate)}
                  </p>
                </div>

                {/* Large Icon-First Quick Actions for Occupied Bed */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  {selectedBed.bed.tenant.phone ? (
                    <a
                      href={`tel:${selectedBed.bed.tenant.phone.replace(/\D/g, '')}`}
                      className="flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-slate-200 bg-slate-50 px-2 py-2.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 dark:border-white/10 dark:bg-[#071118] dark:text-slate-100"
                    >
                      <Phone className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
                      <span>{bedMapCopy.callStudent}</span>
                    </a>
                  ) : (
                    <span className="flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-slate-200/60 bg-slate-50/50 px-2 py-2.5 text-xs font-semibold text-slate-400 dark:border-white/5 dark:bg-[#071118]/40">
                      <Phone className="h-5 w-5 opacity-50" />
                      <span>{bedMapCopy.callStudent}</span>
                    </span>
                  )}
                  <Link
                    to={`/dashboard/billing?search=${encodeURIComponent(selectedBed.bed.tenant.name)}`}
                    className="flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-2 py-2.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/18 dark:border-emerald-400/35 dark:text-emerald-400"
                  >
                    <IndianRupee className="h-5 w-5" />
                    <span>{bedMapCopy.recordRent}</span>
                  </Link>
                  <button
                    type="button"
                    onClick={() => {
                      const activeBed = selectedBed.bed;
                      const activeRoom = selectedBed.room;
                      const activeTenant = activeBed.tenant;
                      if (!activeTenant) return;
                      setSelectedBed(null);
                      setShiftSwapTarget({
                        bed: activeBed,
                        room: activeRoom,
                        tenant: activeTenant,
                      });
                    }}
                    className="flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-sky-500/30 bg-sky-500/10 px-2 py-2.5 text-xs font-semibold text-sky-800 hover:bg-sky-500/20 dark:text-sky-300"
                  >
                    <ArrowRightLeft className="h-5 w-5" />
                    <span>{bedMapCopy.shiftBed}</span>
                  </button>
                  <Link
                    to={`/dashboard/tenants/${selectedBed.bed.tenant.id}?moveOut=1`}
                    className="flex min-h-[68px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-2 py-2.5 text-xs font-semibold text-rose-700 hover:bg-rose-500/20 dark:text-rose-300"
                  >
                    <LogOut className="h-5 w-5" />
                    <span>{bedMapCopy.vacateBed}</span>
                  </Link>
                </div>
                <Link
                  to={`/dashboard/tenants/${selectedBed.bed.tenant.id}`}
                  className="flex min-h-[40px] w-full items-center justify-center rounded-xl border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/5"
                >
                  {bedMapCopy.viewProfile}
                </Link>
              </div>
            ) : (
              <div className="mt-4 space-y-4">
                {/* Large Icon-First Bottom Sheet Actions for Vacant / Hold / Fix */}
                <div className="grid grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    disabled={selectedBed.bed.status === 'MAINTENANCE'}
                    onClick={() =>
                      navigate(
                        `/dashboard/tenants?new=1&propertyId=${activePropId}&bedId=${selectedBed.bed.id}&rent=${selectedBed.bed.effectiveRent}`
                      )
                    }
                    className="pg-btn-primary min-h-[76px] flex-col gap-1.5 rounded-2xl px-2 py-3 text-center text-xs"
                  >
                    <UserPlus className="h-5 w-5" />
                    <span>{bedMapCopy.assignStudent}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBedStatusChange(selectedBed.bed.id, 'RESERVED')}
                    disabled={selectedBed.bed.status === 'RESERVED' || updatingBedId === selectedBed.bed.id}
                    className="flex min-h-[76px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-2 py-3 text-center text-xs font-semibold text-amber-800 hover:bg-amber-500/20 disabled:opacity-40 dark:text-amber-300"
                  >
                    <BookmarkCheck className="h-5 w-5" />
                    <span>{bedMapCopy.reserve}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleBedStatusChange(selectedBed.bed.id, 'MAINTENANCE')}
                    disabled={selectedBed.bed.status === 'MAINTENANCE' || updatingBedId === selectedBed.bed.id}
                    className="flex min-h-[76px] flex-col items-center justify-center gap-1.5 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-2 py-3 text-center text-xs font-semibold text-rose-700 hover:bg-rose-500/20 disabled:opacity-40 dark:text-rose-300"
                  >
                    <Wrench className="h-5 w-5" />
                    <span>{bedMapCopy.maintenance}</span>
                  </button>
                </div>

                {selectedBed.bed.status !== 'VACANT' && (
                  <button
                    type="button"
                    disabled={updatingBedId === selectedBed.bed.id}
                    onClick={() => handleBedStatusChange(selectedBed.bed.id, 'VACANT')}
                    className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    <span>{updatingBedId === selectedBed.bed.id ? 'Updating...' : bedMapCopy.markVacant}</span>
                  </button>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    {bedMapCopy.bedNoteLabel}
                  </label>
                  <input
                    value={bedNotesDraft}
                    onChange={(e) => setBedNotesDraft(e.target.value)}
                    placeholder="e.g., Fan repair / Reserved for Ravi"
                    className="mt-1 w-full rounded-xl border border-slate-200 px-3 py-2.5 text-xs dark:border-white/15 dark:bg-[#071118]"
                  />
                </div>
              </div>
            )}
          </div>
        </AccessibleModal>
      )}

      {/* Edit Hostel Modal */}
      {editingProp && (
        <AccessibleModal
          open
          busy={savingPropEdit}
          onClose={() => setEditingProp(null)}
          ariaLabel="Edit Hostel Details"
        >
          <form
            onSubmit={handleSavePropertyEdit}
            className="pg-modal-panel max-h-[90dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-3xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between gap-2 pb-4">
              <div>
                <h3 className="font-display text-lg font-semibold">Edit Hostel &amp; Public Listing</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Update address, GPS pin, photos, walkthrough video, tariffs &amp; public visibility.
                </p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {editingProp.isPublic && (
                  <Link
                    to={`/pg/${editingProp.slug}`}
                    target="_blank"
                    className="inline-flex min-h-[44px] items-center gap-1 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-50 dark:border-slate-700 dark:text-emerald-300"
                  >
                    <span>Live Page</span>
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                )}
                <button
                  type="button"
                  onClick={() => setEditingProp(null)}
                  aria-label="Close edit hostel modal"
                  className="inline-flex h-11 w-11 min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">Hostel Name *</label>
                <input
                  required
                  value={editPropForm.name}
                  onChange={(e) => setEditPropForm({ ...editPropForm, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">
                  Hostel Block / Street Address &amp; Plus Code *
                </label>
                <input
                  required
                  value={editPropForm.address}
                  onChange={(e) => {
                    const val = e.target.value;
                    const detectedPin = extractPincodeFromAddress(val);
                    const extracted = extractCoordinatesFromMapUrl(val, {
                      address: val,
                      locality: editPropForm.locality,
                      city: editPropForm.city,
                    });
                    setEditPropForm((prev) => ({
                      ...prev,
                      address: val,
                      ...(detectedPin && !prev.pincode ? { pincode: detectedPin } : {}),
                      ...(extracted
                        ? {
                            latitude: extracted.latitude.toFixed(5),
                            longitude: extracted.longitude.toFixed(5),
                          }
                        : {}),
                    }));
                  }}
                  placeholder="e.g., Block B, 6HP2+55M, Vignan University Main Rd"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Locality / Area *</label>
                <input
                  required
                  value={editPropForm.locality}
                  onChange={(e) => setEditPropForm({ ...editPropForm, locality: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium">City *</label>
                  <input
                    required
                    value={editPropForm.city}
                    onChange={(e) => setEditPropForm({ ...editPropForm, city: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Pincode</label>
                  <input
                    value={editPropForm.pincode}
                    maxLength={6}
                    inputMode="numeric"
                    onChange={(e) =>
                      setEditPropForm({
                        ...editPropForm,
                        pincode: e.target.value.replace(/\D/g, '').slice(0, 6),
                      })
                    }
                    placeholder="522213"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium">Hostel Category</label>
                <Select
                  value={editPropForm.genderType}
                  onChange={(e) => setEditPropForm({ ...editPropForm, genderType: e.target.value as any })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="BOYS">Boys</option>
                  <option value="GIRLS">Girls</option>
                  <option value="COED">Co-Ed</option>
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium">Monthly Rent Cycle</label>
                <Select
                  value={editPropForm.billingMode}
                  onChange={(e) => setEditPropForm({ ...editPropForm, billingMode: e.target.value as any })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="FIXED_1ST">1st of Every Month</option>
                  <option value="JOIN_DATE">Student Join Date</option>
                </Select>
              </div>
              {editPropForm.billingMode === 'JOIN_DATE' && (
                <div>
                  <label className="block text-xs font-medium">Default Billing Day (1–28)</label>
                  <input
                    type="number"
                    min={1}
                    max={28}
                    value={editPropForm.billingDay}
                    onChange={(e) =>
                      setEditPropForm({
                        ...editPropForm,
                        billingDay: Math.max(1, Math.min(28, Number(e.target.value) || 1)),
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium">Warden / Contact Name *</label>
                <input
                  required
                  value={editPropForm.contactName}
                  onChange={(e) => setEditPropForm({ ...editPropForm, contactName: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Contact / WhatsApp Mobile *</label>
                <input
                  required
                  value={editPropForm.contactPhone}
                  onChange={(e) => setEditPropForm({ ...editPropForm, contactPhone: e.target.value })}
                  placeholder="10-digit number for Call & WhatsApp"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">Nearby Colleges &amp; Landmarks (comma separated)</label>
                <input
                  value={editPropForm.nearbyLandmarksText}
                  onChange={(e) => setEditPropForm({ ...editPropForm, nearbyLandmarksText: e.target.value })}
                  placeholder="e.g., KL University Gate (500m), Benz Circle"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">2-Sharing Public Tariff (INR, fallback)</label>
                <input
                  type="number"
                  min={500}
                  max={200000}
                  value={editPropForm.doubleSharingRent}
                  onChange={(e) => setEditPropForm({ ...editPropForm, doubleSharingRent: e.target.value })}
                  placeholder="e.g., 7500"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">3-Sharing Public Tariff (INR, fallback)</label>
                <input
                  type="number"
                  min={500}
                  max={200000}
                  value={editPropForm.tripleSharingRent}
                  onChange={(e) => setEditPropForm({ ...editPropForm, tripleSharingRent: e.target.value })}
                  placeholder="e.g., 6000"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>

              {/* Room Shares & Availability Preview (live from Rooms & Beds) */}
              <div className="sm:col-span-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                      <BedDouble className="h-3.5 w-3.5 text-[#10B981]" />
                      Room Shares &amp; Availability (Shown on Public Page)
                    </span>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Live room pricing overrides fallback tariffs above whenever rooms are added.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const targetId = editingProp.id;
                      setActivePropId(targetId);
                      setEditingProp(null);
                      setTimeout(() => {
                        document.getElementById('bed-map')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      }, 80);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-600/40 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-[#065F46] hover:bg-emerald-100 dark:border-emerald-800/60 dark:bg-emerald-950/50 dark:text-emerald-300"
                  >
                    <span>Manage Rooms &amp; Beds →</span>
                  </button>
                </div>
                {Array.isArray(editingProp.roomSummary) && editingProp.roomSummary.length > 0 ? (
                  <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                    {editingProp.roomSummary.map((r) => {
                      const rentVal = r.minRent ?? r.rentPerBed ?? 0;
                      const hasAc = Boolean(r.acAvailable ?? r.isAc);
                      const hasNonAc = r.hasNonAc ?? !hasAc;
                      const acText = hasAc && hasNonAc ? 'AC & Non-AC' : hasAc ? 'AC' : 'Non-AC';
                      return (
                        <div
                          key={r.roomType}
                          className="flex items-center justify-between rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                        >
                          <div>
                            <p className="font-semibold text-slate-900 dark:text-white">
                              {r.roomType.charAt(0) + r.roomType.slice(1).toLowerCase()} Sharing
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              {acText} · {r.vacantBeds}/{r.totalBeds} free
                            </p>
                          </div>
                          <span className="font-mono font-bold text-[#065F46] dark:text-emerald-400">
                            {rentVal > 0 ? `₹${rentVal.toLocaleString('en-IN')}` : '—'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-slate-500 dark:text-slate-400">
                    No rooms added yet. Click &quot;Manage Rooms &amp; Beds →&quot; to add floors, rooms &amp; beds, or set fallback tariffs above.
                  </p>
                )}
              </div>

              <HostelAmenitiesRulesEditor
                amenities={editPropForm.amenities}
                rules={editPropForm.rules}
                onAmenitiesChange={(nextAmenities) =>
                  setEditPropForm((prev) => ({ ...prev, amenities: nextAmenities }))
                }
                onRulesChange={(nextRules) =>
                  setEditPropForm((prev) => ({ ...prev, rules: nextRules }))
                }
              />
              <ExactLocationPinField
                address={editPropForm.address}
                locality={editPropForm.locality}
                city={editPropForm.city}
                pincode={editPropForm.pincode}
                landmarks={editPropForm.nearbyLandmarksText}
                latitude={editPropForm.latitude}
                longitude={editPropForm.longitude}
                geocodeEndpoint="/api/properties/geocode"
                onChangeCoordinates={(latitude, longitude) =>
                  setEditPropForm((prev) => ({ ...prev, latitude, longitude }))
                }
                onNotify={showToast}
              />
              <HostelMediaEditor
                photos={editPropForm.photos}
                videos={editPropForm.videos}
                onPhotosChange={(nextPhotos) =>
                  setEditPropForm((prev) => ({ ...prev, photos: nextPhotos }))
                }
                onVideosChange={(nextVideos) =>
                  setEditPropForm((prev) => ({ ...prev, videos: nextVideos }))
                }
                onNotify={showToast}
                isPublicListing={editPropForm.isPublic}
              />
                  <div className="sm:col-span-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  {isListingOnly
                    ? 'Free / Vacant Beds Shown to Students (Manual Listing-Only)'
                    : 'Free & Total Beds Sync'}
                </p>
                {isListingOnly ? (
                  <>
                    <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      Set exact free beds (0–9) or choose <strong>10+</strong> to display &ldquo;10+ beds free&rdquo; on public browsing pages.
                    </p>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((val) => {
                        const selected = editPropForm.manualVacantBeds === val;
                        return (
                          <button
                            key={val}
                            type="button"
                            onClick={() =>
                              setEditPropForm({
                                ...editPropForm,
                                manualVacantBeds: val,
                              })
                            }
                            className={`min-h-[44px] min-w-[44px] rounded-xl border px-3 py-1 font-mono text-xs font-bold transition-colors active:scale-95 ${
                              selected
                                ? 'border-[#065F46] bg-[#065F46] text-white'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-[#0B1220] dark:text-slate-200 dark:hover:bg-white/5'
                            }`}
                          >
                            {val === 10 ? '10+' : val}
                          </button>
                        );
                      })}
                    </div>
                  </>
                ) : (
                  <p className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-300">
                    Automatic via PGMantra Software: showing <strong>{editingProp.stats.vacantBeds} free</strong> of{' '}
                    <strong>{editingProp.stats.totalBeds} total beds</strong> directly from your live Rooms &amp; Beds.
                  </p>
                )}
              </div>
              <div className="sm:col-span-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  Social Media Pages (Shown on Hostel Overview)
                </p>
                <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                  Optional Instagram, Facebook, and YouTube links so students can inspect your hostel updates.
                </p>
                <div className="mt-2.5 grid gap-2.5 sm:grid-cols-3">
                  <input
                    type="text"
                    placeholder="Instagram URL or @handle"
                    value={editPropForm.instagramUrl}
                    onChange={(e) => setEditPropForm({ ...editPropForm, instagramUrl: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="text"
                    placeholder="Facebook page URL"
                    value={editPropForm.facebookUrl}
                    onChange={(e) => setEditPropForm({ ...editPropForm, facebookUrl: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="text"
                    placeholder="YouTube channel or video URL"
                    value={editPropForm.youtubeUrl}
                    onChange={(e) => setEditPropForm({ ...editPropForm, youtubeUrl: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">Description (Optional)</label>
                <textarea
                  rows={2}
                  value={editPropForm.description}
                  onChange={(e) => setEditPropForm({ ...editPropForm, description: e.target.value })}
                  placeholder="Short description shown on public PG listing"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <label className="sm:col-span-2 flex items-center gap-2 pt-1 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={editPropForm.isPublic}
                  onChange={(e) => setEditPropForm({ ...editPropForm, isPublic: e.target.checked })}
                />
                <span>Show hostel on PGMantra public directory &amp; browsing page</span>
              </label>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingProp(null)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPropEdit}
                className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
              >
                {savingPropEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Edit Room Details Modal */}
      {editingRoom && (() => {
        const editMismatch = detectRoomFloorMismatch({
          roomNumber: editRoomForm.roomNumber,
          selectedFloorId: editRoomForm.floorId,
          floors,
        });
        const selectedEditFloor = floors.find((f) => f.id === editRoomForm.floorId);

        return (
        <AccessibleModal
          open
          busy={savingRoomEdit}
          onClose={() => setEditingRoom(null)}
          ariaLabel={`Edit Room ${editingRoom.roomNumber}`}
        >
          <form
            onSubmit={handleSaveRoomEdit}
            className="pg-modal-panel max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Edit Room {editingRoom.roomNumber}</h3>
              <button
                type="button"
                onClick={() => setEditingRoom(null)}
                aria-label="Close modal"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="edit-room-floor" className="block text-xs font-medium">Floor *</label>
                <Select
                  id="edit-room-floor"
                  aria-label="Floor"
                  value={editRoomForm.floorId || floors[0]?.id || ''}
                  onChange={(e) => {
                    setConfirmEditFloorMismatch(false);
                    setEditRoomForm({ ...editRoomForm, floorId: Number(e.target.value) });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                >
                  {floors.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium">Room Number *</label>
                <input
                  required
                  value={editRoomForm.roomNumber}
                  onChange={(e) => {
                    setConfirmEditFloorMismatch(false);
                    setEditRoomForm({ ...editRoomForm, roomNumber: e.target.value });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              {editMismatch && (
                <div className="space-y-2 rounded-xl border border-amber-400/60 bg-amber-50/85 p-3 text-xs text-amber-950 sm:col-span-2 dark:border-amber-500/40 dark:bg-amber-950/35 dark:text-amber-100">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="min-w-0 space-y-1.5">
                      <p className="font-semibold">{editMismatch.message}</p>
                      {editMismatch.suggestedFloor && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditRoomForm((prev) => ({
                              ...prev,
                              floorId: editMismatch.suggestedFloor!.id,
                            }));
                            setConfirmEditFloorMismatch(false);
                          }}
                          className="inline-flex min-h-[34px] items-center rounded-lg bg-amber-600 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-500"
                        >
                          Move to {editMismatch.suggestedFloor.name}
                        </button>
                      )}
                      <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11px] font-medium">
                        <input
                          type="checkbox"
                          checked={confirmEditFloorMismatch}
                          onChange={(e) => setConfirmEditFloorMismatch(e.target.checked)}
                          className="h-3.5 w-3.5 accent-amber-600"
                        />
                        <span>
                          Yes, keep Room {editRoomForm.roomNumber.trim()} on{' '}
                          {selectedEditFloor?.name ?? 'this floor'} intentionally
                        </span>
                      </label>
                    </div>
                  </div>
                </div>
              )}
              {editingRoom.roomCategory === 'MANAGEMENT' ? (
                <>
                  <div>
                    <label htmlFor="edit-mgmt-purpose" className="block text-xs font-medium">
                      Management Purpose
                    </label>
                    <Select
                      id="edit-mgmt-purpose"
                      value={editRoomForm.managementPurpose}
                      onChange={(e) =>
                        setEditRoomForm({
                          ...editRoomForm,
                          managementPurpose: e.target.value as ManagementPurpose,
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      {MANAGEMENT_PURPOSES.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium">Occupant / Internal Note (Optional)</label>
                    <input
                      maxLength={120}
                      placeholder="e.g. Ramesh – Warden"
                      value={editRoomForm.managementNote}
                      onChange={(e) => setEditRoomForm({ ...editRoomForm, managementNote: e.target.value })}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                </>
              ) : (
                <>
                  <div>
                    <label htmlFor="edit-room-sharing-type" className="block text-xs font-medium">Sharing Type</label>
                    <Select
                      id="edit-room-sharing-type"
                      aria-label="Sharing Type"
                      value={editRoomForm.roomType}
                      onChange={(e) => setEditRoomForm({ ...editRoomForm, roomType: e.target.value as any })}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      <option value="SINGLE">Single</option>
                      <option value="DOUBLE">Double</option>
                      <option value="TRIPLE">Triple</option>
                      <option value="DORM">Dorm</option>
                    </Select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-xs font-medium">Monthly Rent / Bed (₹) *</label>
                    <input
                      type="number"
                      required
                      min={1000}
                      value={editRoomForm.rentPerBed}
                      onChange={(e) => setEditRoomForm({ ...editRoomForm, rentPerBed: Number(e.target.value) })}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                </>
              )}
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={editRoomForm.isAc}
                  onChange={(e) => setEditRoomForm({ ...editRoomForm, isAc: e.target.checked })}
                />
                <span>Air Conditioned (AC)</span>
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={editRoomForm.attachedBath}
                  onChange={(e) => setEditRoomForm({ ...editRoomForm, attachedBath: e.target.checked })}
                />
                <span>Attached Bathroom</span>
              </label>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingRoom(null)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingRoomEdit || (Boolean(editMismatch) && !confirmEditFloorMismatch)}
                className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
              >
                {savingRoomEdit ? 'Saving...' : 'Save Room Changes'}
              </button>
            </div>
          </form>
        </AccessibleModal>
        );
      })()}

      {/* Configure Room Capacity Modal */}
      {capacityRoom && (
        <AccessibleModal
          open
          busy={savingCapacity}
          onClose={() => setCapacityRoom(null)}
          ariaLabel={`Room ${capacityRoom.roomNumber} Capacity`}
        >
          <form
            onSubmit={handleSaveRoomCapacity}
            className="pg-modal-panel max-h-[90dvh] w-full max-w-sm overflow-y-auto overscroll-contain rounded-t-3xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between pb-3">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Room {capacityRoom.roomNumber} Capacity</h3>
              <button
                type="button"
                onClick={() => setCapacityRoom(null)}
                aria-label="Close modal"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Capacity {capacityRoom.capacity} · Occupied {capacityRoom.occupiedBeds} · Available {capacityRoom.availableBeds}.
              Capacity can be reduced only by removing vacant beds.
            </p>
            <div className="mt-4">
              <label className="block text-xs font-medium">Beds in this room (1–8)</label>
              <input
                type="number"
                required
                min={1}
                max={8}
                value={capacityDraft}
                onChange={(e) => setCapacityDraft(Number(e.target.value))}
                className="pg-input mt-1 w-full font-mono text-sm"
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCapacityRoom(null)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingCapacity}
                className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
              >
                {savingCapacity ? 'Saving...' : 'Save Capacity'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Add Hostel Modal */}
      {showAddProp && (
        <AccessibleModal
          open
          onClose={() => setShowAddProp(false)}
          ariaLabel="Add New Hostel"
        >
          <form
            onSubmit={handleCreateProperty}
            className="pg-modal-panel max-h-[90dvh] w-full max-w-lg overflow-y-auto overscroll-contain rounded-t-3xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Add New Hostel</h3>
              <button
                type="button"
                onClick={() => setShowAddProp(false)}
                aria-label="Close modal"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">Hostel Name *</label>
                <input
                  required
                  value={propForm.name}
                  onChange={(e) => setPropForm({ ...propForm, name: e.target.value })}
                  placeholder="e.g., Sri Sai Boys Hostel"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">
                  Hostel Block / Street Address &amp; Plus Code *
                </label>
                <input
                  required
                  value={propForm.address}
                  onChange={(e) => {
                    const val = e.target.value;
                    const detectedPin = extractPincodeFromAddress(val);
                    const extracted = extractCoordinatesFromMapUrl(val, {
                      address: val,
                      locality: propForm.locality,
                      city: propForm.city,
                    });
                    setPropForm((prev) => ({
                      ...prev,
                      address: val,
                      ...(detectedPin && !prev.pincode ? { pincode: detectedPin } : {}),
                      ...(extracted
                        ? {
                            latitude: extracted.latitude.toFixed(5),
                            longitude: extracted.longitude.toFixed(5),
                          }
                        : {}),
                    }));
                  }}
                  placeholder="e.g., Block B, 6HP2+55M, Vignan University Main Rd"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Area / Locality *</label>
                <input
                  required
                  value={propForm.locality}
                  onChange={(e) => setPropForm({ ...propForm, locality: e.target.value })}
                  placeholder="e.g., Vadlamudi"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium">City *</label>
                  <input
                    required
                    value={propForm.city}
                    onChange={(e) => setPropForm({ ...propForm, city: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Pincode</label>
                  <input
                    value={propForm.pincode}
                    maxLength={6}
                    inputMode="numeric"
                    onChange={(e) =>
                      setPropForm({
                        ...propForm,
                        pincode: e.target.value.replace(/\D/g, '').slice(0, 6),
                      })
                    }
                    placeholder="522213"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium">Hostel Category</label>
                <Select
                  value={propForm.genderType}
                  onChange={(e) => setPropForm({ ...propForm, genderType: e.target.value as any })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="BOYS">Boys</option>
                  <option value="GIRLS">Girls</option>
                  <option value="COED">Co-Ed</option>
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium">Rent Cycle</label>
                <Select
                  value={propForm.billingMode}
                  onChange={(e) => setPropForm({ ...propForm, billingMode: e.target.value as any })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="FIXED_1ST">1st of Every Month</option>
                  <option value="JOIN_DATE">Student Join-Date Cycle</option>
                </Select>
              </div>
              {propForm.billingMode === 'JOIN_DATE' && (
                <div>
                  <label className="block text-xs font-medium">Default Billing Day (1–28)</label>
                  <input
                    type="number"
                    min={1}
                    max={28}
                    value={propForm.billingDay}
                    onChange={(e) =>
                      setPropForm({
                        ...propForm,
                        billingDay: Math.max(1, Math.min(28, Number(e.target.value) || 1)),
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium">Warden / Contact Name *</label>
                <input
                  required
                  value={propForm.contactName}
                  onChange={(e) => setPropForm({ ...propForm, contactName: e.target.value })}
                  placeholder="Manager full name"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Contact Mobile *</label>
                <input
                  required
                  value={propForm.contactPhone}
                  onChange={(e) => setPropForm({ ...propForm, contactPhone: e.target.value })}
                  placeholder="+91 98765 43210"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">Nearby Colleges / Landmarks (comma-separated, optional)</label>
                <input
                  value={propForm.nearbyLandmarksText}
                  onChange={(e) => setPropForm({ ...propForm, nearbyLandmarksText: e.target.value })}
                  placeholder="e.g., Vignan University Main Gate, Vadlamudi Bus Stop"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <ExactLocationPinField
                address={propForm.address}
                locality={propForm.locality}
                city={propForm.city}
                pincode={propForm.pincode}
                landmarks={propForm.nearbyLandmarksText}
                latitude={propForm.latitude}
                longitude={propForm.longitude}
                geocodeEndpoint="/api/properties/geocode"
                onChangeCoordinates={(latitude, longitude) =>
                  setPropForm((prev) => ({ ...prev, latitude, longitude }))
                }
                onNotify={showToast}
              />
              <HostelMediaEditor
                photos={propForm.photos}
                videos={propForm.videos}
                onPhotosChange={(nextPhotos) =>
                  setPropForm((prev) => ({ ...prev, photos: nextPhotos }))
                }
                onVideosChange={(nextVideos) =>
                  setPropForm((prev) => ({ ...prev, videos: nextVideos }))
                }
                onNotify={showToast}
                isPublicListing={false}
              />
              <HostelAmenitiesRulesEditor
                amenities={propForm.amenities}
                rules={propForm.rules}
                onAmenitiesChange={(nextAmenities) =>
                  setPropForm((prev) => ({ ...prev, amenities: nextAmenities }))
                }
                onRulesChange={(nextRules) =>
                  setPropForm((prev) => ({ ...prev, rules: nextRules }))
                }
              />
              {isListingOnly && (
                <div className="sm:col-span-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Free / Vacant Beds Shown to Students (Manual Listing-Only)
                  </p>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    Select 0–9 or <strong>10+</strong> so students see accurate bed availability.
                  </p>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((val) => {
                      const selected = propForm.manualVacantBeds === val;
                      return (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setPropForm({ ...propForm, manualVacantBeds: val })}
                          className={`min-h-[34px] min-w-[40px] rounded-lg border px-2.5 py-1 font-mono text-xs font-bold transition-colors ${
                            selected
                              ? 'border-[#065F46] bg-[#065F46] text-white'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-[#0B1220] dark:text-slate-200 dark:hover:bg-white/5'
                          }`}
                        >
                          {val === 10 ? '10+' : val}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              <div className="sm:col-span-2 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  Social Media Pages (Optional — Shown on Hostel Overview)
                </p>
                <div className="mt-2 grid gap-2.5 sm:grid-cols-3">
                  <input
                    type="text"
                    placeholder="Instagram URL or @handle"
                    value={propForm.instagramUrl}
                    onChange={(e) => setPropForm({ ...propForm, instagramUrl: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="text"
                    placeholder="Facebook page URL"
                    value={propForm.facebookUrl}
                    onChange={(e) => setPropForm({ ...propForm, facebookUrl: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    type="text"
                    placeholder="YouTube channel or video URL"
                    value={propForm.youtubeUrl}
                    onChange={(e) => setPropForm({ ...propForm, youtubeUrl: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium">Description (Optional)</label>
                <textarea
                  rows={2}
                  value={propForm.description}
                  onChange={(e) => setPropForm({ ...propForm, description: e.target.value })}
                  placeholder="Short description shown on public PG listing"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
            {propConflict && (
              <DuplicateConflictBanner
                conflict={propConflict}
                className="mb-4"
                onDismiss={() => setPropConflict(null)}
                onViewExisting={(rec) => {
                  setPropConflict(null);
                  setShowAddProp(false);
                  setActivePropId(rec.id);
                }}
                onCancel={() => {
                  setPropConflict(null);
                  setShowAddProp(false);
                }}
              />
            )}
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                disabled={createPropLock.submitting}
                onClick={() => {
                  setPropConflict(null);
                  setShowAddProp(false);
                }}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={createPropLock.submitting}
                className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
              >
                {createPropLock.submitting ? 'Creating...' : 'Create Hostel'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Add Floor Modal */}
      {showAddFloor && (
        <AccessibleModal
          open
          busy={addFloorLock.submitting}
          onClose={() => {
            setFloorConflict(null);
            setShowAddFloor(false);
          }}
          ariaLabel="Add Floor"
        >
          <form
            onSubmit={handleAddFloor}
            className="pg-modal-panel max-h-[90dvh] w-full max-w-sm overflow-y-auto overscroll-contain rounded-t-3xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-white/10 dark:bg-[#0B1220]"
          >
            <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Add Floor</h3>
            {floorConflict && (
              <DuplicateConflictBanner
                conflict={floorConflict}
                className="mt-3"
                onDismiss={() => setFloorConflict(null)}
                onViewExisting={() => {
                  setFloorConflict(null);
                  setShowAddFloor(false);
                }}
                onCancel={() => {
                  setFloorConflict(null);
                  setShowAddFloor(false);
                }}
              />
            )}
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium">Floor Name</label>
                <input
                  required
                  value={floorForm.name}
                  onChange={(e) => {
                    setFloorConflict(null);
                    setFloorForm({ ...floorForm, name: e.target.value });
                  }}
                  className="pg-input mt-1 w-full text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Floor Number</label>
                <input
                  type="number"
                  required
                  value={floorForm.floorNumber}
                  onChange={(e) => {
                    setFloorConflict(null);
                    setFloorForm({ ...floorForm, floorNumber: Number(e.target.value) });
                  }}
                  className="pg-input mt-1 w-full font-mono text-sm"
                />
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" disabled={addFloorLock.submitting} onClick={() => setShowAddFloor(false)} className="pg-btn-secondary min-h-10 px-4 py-2 text-xs">
                Cancel
              </button>
              <button type="submit" disabled={addFloorLock.submitting} className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60">
                {addFloorLock.submitting ? 'Adding...' : 'Add Floor'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Add Room Modal with Bed Count Stepper (- / +) & Duplicate Previous Room */}
      {showAddRoom && (() => {
        const selectedFloorObj = floors.find((f) => f.id === roomForm.floorId);
        const rentableOnSelected = (selectedFloorObj?.rooms ?? []).filter(
          (r) => r.roomCategory !== 'MANAGEMENT'
        );
        const fallbackFloorWithRoom = [...floors]
          .reverse()
          .find((f) => (f.rooms ?? []).some((r) => r.roomCategory !== 'MANAGEMENT'));
        const fallbackRentable = (fallbackFloorWithRoom?.rooms ?? []).filter(
          (r) => r.roomCategory !== 'MANAGEMENT'
        );
        const previousRoom =
          rentableOnSelected.length > 0
            ? rentableOnSelected[rentableOnSelected.length - 1]
            : fallbackRentable.length > 0
              ? fallbackRentable[fallbackRentable.length - 1]
              : undefined;
        const suggestedNextNumber = previousRoom ? incrementRoomNumber(previousRoom.roomNumber) : '';
        const previewLabels = Array.from({ length: Math.max(1, Math.min(8, roomForm.bedCount)) }, (_, i) => `B${i + 1}`);
        const effectiveAddFloorId = floors.some((f) => f.id === roomForm.floorId)
          ? roomForm.floorId
          : floors[0]?.id ?? 0;
        const addMismatch = effectiveAddFloorId
          ? detectRoomFloorMismatch({
              roomNumber: roomForm.roomNumber,
              selectedFloorId: effectiveAddFloorId,
              floors,
            })
          : null;
        const selectedAddFloor = floors.find((f) => f.id === effectiveAddFloorId);

        return (
          <AccessibleModal
            open
            onClose={() => setShowAddRoom(false)}
            ariaLabel="Add Room and Auto-Create Beds"
          >
            <form
              onSubmit={handleAddRoom}
              className="pg-modal-panel pointer-events-auto max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-white/10 dark:bg-[#0B1220]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                  Add Room &amp; Beds
                </h3>
                {previousRoom && roomForm.roomCategory !== 'MANAGEMENT' && (
                  <button
                    type="button"
                    onClick={() =>
                      setRoomForm((prev) => ({
                        ...prev,
                        roomCategory: 'RENTABLE',
                        roomNumber: incrementRoomNumber(previousRoom.roomNumber),
                        roomType: previousRoom.roomType,
                        bedCount: Math.max(1, Math.min(8, previousRoom.capacity || previousRoom.beds.length || 2)),
                        rentPerBed: previousRoom.rentPerBed >= 1000 ? previousRoom.rentPerBed : 6000,
                        isAc: previousRoom.isAc,
                        attachedBath: previousRoom.attachedBath,
                      }))
                    }
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-[#065F46] hover:bg-emerald-500/20 dark:text-emerald-300"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Duplicate Room {previousRoom.roomNumber} → {suggestedNextNumber}</span>
                  </button>
                )}
              </div>

              <div className="mt-4 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setRoomForm({ ...roomForm, roomCategory: 'RENTABLE' })}
                  className={`min-h-[42px] rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                    roomForm.roomCategory === 'RENTABLE'
                      ? 'border-emerald-500 bg-emerald-500/15 text-emerald-800 dark:text-emerald-200'
                      : 'border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-300'
                  }`}
                >
                  Rentable Room
                </button>
                <button
                  type="button"
                  onClick={() => setRoomForm({ ...roomForm, roomCategory: 'MANAGEMENT' })}
                  className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                    roomForm.roomCategory === 'MANAGEMENT'
                      ? 'border-indigo-500 bg-indigo-500/15 text-indigo-800 dark:text-indigo-200'
                      : 'border-slate-200 text-slate-600 dark:border-slate-800 dark:text-slate-300'
                  }`}
                >
                  <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                  Management Room
                </button>
              </div>

              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="pointer-events-auto">
                  <label htmlFor="add-room-floor" className="block text-xs font-medium text-slate-700 dark:text-slate-300">Floor</label>
                  <Select
                    id="add-room-floor"
                    aria-label="Floor"
                    value={floors.some((f) => f.id === roomForm.floorId) ? roomForm.floorId : floors[0]?.id ?? ''}
                    onChange={(e) => {
                      setConfirmAddFloorMismatch(false);
                      setRoomForm({ ...roomForm, floorId: Number(e.target.value) });
                    }}
                    className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-white/15 dark:bg-slate-950"
                  >
                    {floors.length === 0 ? (
                      <option value="" disabled>
                        Add a floor first
                      </option>
                    ) : (
                      floors.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.name}
                        </option>
                      ))
                    )}
                  </Select>
                </div>
                <div className="pointer-events-auto">
                  <label htmlFor="add-room-number" className="block text-xs font-medium text-slate-700 dark:text-slate-300">Room Number</label>
                  <input
                    id="add-room-number"
                    required
                    placeholder="e.g., 101"
                    value={roomForm.roomNumber}
                    onChange={(e) => {
                      setConfirmAddFloorMismatch(false);
                      setRoomForm({ ...roomForm, roomNumber: e.target.value });
                    }}
                    className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-white/15 dark:bg-slate-950"
                  />
                </div>
                {addMismatch && (
                  <div className="space-y-2 rounded-xl border border-amber-400/60 bg-amber-50/85 p-3 text-xs text-amber-950 sm:col-span-2 dark:border-amber-500/40 dark:bg-amber-950/35 dark:text-amber-100">
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                      <div className="min-w-0 space-y-1.5">
                        <p className="font-semibold">{addMismatch.message}</p>
                        {addMismatch.suggestedFloor && (
                          <button
                            type="button"
                            onClick={() => {
                              setRoomForm((prev) => ({
                                ...prev,
                                floorId: addMismatch.suggestedFloor!.id,
                              }));
                              setConfirmAddFloorMismatch(false);
                            }}
                            className="inline-flex min-h-[34px] items-center rounded-lg bg-amber-600 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-500"
                          >
                            Switch to {addMismatch.suggestedFloor.name}
                          </button>
                        )}
                        <label className="flex cursor-pointer items-center gap-2 pt-0.5 text-[11px] font-medium">
                          <input
                            type="checkbox"
                            checked={confirmAddFloorMismatch}
                            onChange={(e) => setConfirmAddFloorMismatch(e.target.checked)}
                            className="h-3.5 w-3.5 accent-amber-600"
                          />
                          <span>
                            Yes, add Room {roomForm.roomNumber.trim()} to{' '}
                            {selectedAddFloor?.name ?? 'this floor'} intentionally
                          </span>
                        </label>
                      </div>
                    </div>
                  </div>
                )}
                {roomForm.roomCategory === 'MANAGEMENT' ? (
                  <>
                    <div className="sm:col-span-2">
                      <label htmlFor="add-room-mgmt-purpose" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Internal Purpose
                      </label>
                      <Select
                        id="add-room-mgmt-purpose"
                        value={roomForm.managementPurpose}
                        onChange={(e) =>
                          setRoomForm({
                            ...roomForm,
                            managementPurpose: e.target.value as ManagementPurpose,
                          })
                        }
                        className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-white/15 dark:bg-slate-950"
                      >
                        {MANAGEMENT_PURPOSES.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor="add-room-mgmt-note" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                        Occupant / Note (Optional)
                      </label>
                      <input
                        id="add-room-mgmt-note"
                        maxLength={120}
                        placeholder="e.g. Ramesh – Warden"
                        value={roomForm.managementNote}
                        onChange={(e) => setRoomForm({ ...roomForm, managementNote: e.target.value })}
                        className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-white/15 dark:bg-slate-950"
                      />
                    </div>
                    <div className="rounded-xl border border-indigo-300/60 bg-indigo-50/60 px-3 py-2 text-xs text-indigo-900 sm:col-span-2 dark:border-indigo-500/30 dark:bg-indigo-950/30 dark:text-indigo-200">
                      Non-billable internal room: 0 beds will be created and this room is excluded from occupancy and rent billing.
                    </div>
                  </>
                ) : (
                  <>
                <div className="pointer-events-auto">
                  <label htmlFor="add-room-sharing-type" className="block text-xs font-medium text-slate-700 dark:text-slate-300">Sharing Type</label>
                  <Select
                    id="add-room-sharing-type"
                    aria-label="Sharing Type"
                    value={roomForm.roomType}
                    onChange={(e) => {
                      const rt = e.target.value as any;
                      const count = rt === 'SINGLE' ? 1 : rt === 'DOUBLE' ? 2 : rt === 'TRIPLE' ? 3 : 4;
                      setRoomForm({ ...roomForm, roomType: rt, bedCount: count });
                    }}
                    className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-white/15 dark:bg-slate-950"
                  >
                    <option value="SINGLE">Single</option>
                    <option value="DOUBLE">Double</option>
                    <option value="TRIPLE">Triple</option>
                    <option value="DORM">Dorm</option>
                  </Select>
                </div>
                <div className="pointer-events-auto">
                  <label htmlFor="add-room-rent" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                    Monthly Rent / Bed (₹)
                  </label>
                  <input
                    id="add-room-rent"
                    type="number"
                    min={1000}
                    required
                    value={roomForm.rentPerBed}
                    onChange={(e) => setRoomForm({ ...roomForm, rentPerBed: Number(e.target.value) })}
                    className="mt-1 min-h-10 w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm dark:border-white/15 dark:bg-slate-950"
                  />
                </div>

                {/* Bed Count Stepper (- / +) */}
                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-white/15 dark:bg-slate-950/70">
                    <div>
                      <span className="block text-xs font-semibold text-slate-800 dark:text-slate-200">
                        Beds in this room
                      </span>
                      <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
                        Auto-creates: {previewLabels.join(' · ')}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        aria-label="Decrease bed count"
                        disabled={roomForm.bedCount <= 1}
                        onClick={() =>
                          setRoomForm((prev) => ({ ...prev, bedCount: Math.max(1, prev.bedCount - 1) }))
                        }
                        className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-40 dark:border-white/20 dark:bg-slate-900 dark:text-white"
                      >
                        −
                      </button>
                      <span className="w-8 text-center font-mono text-base font-bold tabular-nums text-slate-950 dark:text-white">
                        {roomForm.bedCount}
                      </span>
                      <button
                        type="button"
                        aria-label="Increase bed count"
                        disabled={roomForm.bedCount >= 8}
                        onClick={() =>
                          setRoomForm((prev) => ({ ...prev, bedCount: Math.min(8, prev.bedCount + 1) }))
                        }
                        className="inline-flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white text-base font-bold text-slate-800 hover:bg-slate-100 disabled:opacity-40 dark:border-white/20 dark:bg-slate-900 dark:text-white"
                      >
                        +
                      </button>
                    </div>
                  </div>
                </div>
                  </>
                )}

                <label className="flex min-h-[40px] items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={roomForm.isAc}
                    onChange={(e) => setRoomForm({ ...roomForm, isAc: e.target.checked })}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  <span>Air Conditioned (AC)</span>
                </label>
                <label className="flex min-h-[40px] items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={roomForm.attachedBath}
                    onChange={(e) => setRoomForm({ ...roomForm, attachedBath: e.target.checked })}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  <span>Attached Bathroom</span>
                </label>
              </div>
            {roomConflict && (
              <DuplicateConflictBanner
                conflict={roomConflict}
                className="mt-4"
                onDismiss={() => setRoomConflict(null)}
                onViewExisting={() => {
                  setRoomConflict(null);
                  setShowAddRoom(false);
                }}
                onCancel={() => {
                  setRoomConflict(null);
                  setShowAddRoom(false);
                }}
              />
            )}
              <div className="mt-6 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={addRoomLock.submitting}
                  onClick={() => {
                    setRoomConflict(null);
                    setShowAddRoom(false);
                  }}
                  className="min-h-10 rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-white/15"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addRoomLock.submitting || (Boolean(addMismatch) && !confirmAddFloorMismatch)}
                  className="min-h-10 rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60 dark:bg-emerald-600"
                >
                  {addRoomLock.submitting
                    ? 'Creating...'
                    : roomForm.roomCategory === 'MANAGEMENT'
                      ? 'Create Management Room'
                      : `Create Room & ${roomForm.bedCount} Beds`}
                </button>
              </div>
            </form>
          </AccessibleModal>
        );
      })()}

      {showAddArchivedProp && (
        <AccessibleModal
          open
          busy={savingArchivedProp}
          onClose={() => setShowAddArchivedProp(false)}
          ariaLabel="Add Old or Closed Hostel"
        >
          <form
            onSubmit={(e) => void handleCreateArchivedProperty(e)}
            className="pg-modal-panel max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between pb-3">
              <div>
                <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">Add Old / Closed Hostel</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Saved as archived for previous stays only — never billed or published.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddArchivedProp(false)}
                aria-label="Close modal"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium">Hostel Name *</label>
                <input
                  required
                  value={archivedForm.name}
                  onChange={(e) => setArchivedForm({ ...archivedForm, name: e.target.value })}
                  placeholder="e.g., Old Venkateswara Branch"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium">City *</label>
                  <input
                    required
                    value={archivedForm.city}
                    onChange={(e) => setArchivedForm({ ...archivedForm, city: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium">Locality</label>
                  <input
                    value={archivedForm.locality}
                    onChange={(e) => setArchivedForm({ ...archivedForm, locality: e.target.value })}
                    placeholder="Area / Street"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium">Type</label>
                <Select
                  value={archivedForm.genderType}
                  onChange={(e) => setArchivedForm({ ...archivedForm, genderType: e.target.value as 'BOYS' | 'GIRLS' | 'COED' })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="COED">Co-Ed / Mixed</option>
                  <option value="BOYS">Boys Hostel</option>
                  <option value="GIRLS">Girls Hostel</option>
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium">Archive Notes (optional)</label>
                <input
                  value={archivedForm.description}
                  onChange={(e) => setArchivedForm({ ...archivedForm, description: e.target.value })}
                  placeholder="e.g., Closed lease in March 2025"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddArchivedProp(false)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingArchivedProp}
                className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
              >
                {savingArchivedProp ? 'Saving...' : 'Save Closed Hostel'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      <ConfirmDialog
        open={Boolean(archiveTarget)}
        title={`Move "${archiveTarget?.name}" to Old / Closed Hostels?`}
        description="All historical stays and payment records remain viewable in your Logbook, while active billing, public listings, and subscription property counts exclude it."
        confirmLabel="Move to Closed Hostels"
        loading={archiving}
        onConfirm={handleArchiveProperty}
        onCancel={() => setArchiveTarget(null)}
      />

      {activeProperty && (
        <BulkRoomSetupModal
          open={showBulkAddModal}
          propertyId={activeProperty.id}
          propertyName={activeProperty.name}
          existingRoomNumbers={(floors ?? []).flatMap((f) =>
            (f.rooms ?? []).map((r) => r.roomNumber)
          )}
          onClose={() => setShowBulkAddModal(false)}
          onCreated={async () => {
            if (activePropId) {
              await Promise.all([loadBedMap(activePropId), loadProperties()]);
            }
          }}
        />
      )}

      {convertRoomTarget && (
        <AccessibleModal
          open
          busy={convertingRoom}
          onClose={() => setConvertRoomTarget(null)}
          ariaLabel={`Convert Room ${convertRoomTarget.roomNumber}`}
        >
          <form
            onSubmit={handleConvertRoomCategory}
            className="pg-modal-panel max-h-[90dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl border border-slate-200 bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-2xl sm:p-6 dark:border-white/10 dark:bg-[#0B1220]"
          >
            <div className="flex items-center justify-between gap-2 pb-3">
              <div className="flex items-center gap-2">
                <Shield className="h-4 w-4 text-indigo-600 dark:text-indigo-400" />
                <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                  {convertRoomTarget.roomCategory === 'MANAGEMENT'
                    ? `Convert Room ${convertRoomTarget.roomNumber} to Rentable`
                    : `Mark Room ${convertRoomTarget.roomNumber} as Management`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setConvertRoomTarget(null)}
                aria-label="Close modal"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-white/10"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {convertRoomTarget.roomCategory === 'MANAGEMENT' ? (
              <div className="space-y-3">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Choose sharing capacity and monthly rent per bed. Beds will be auto-created for admissions and billing.
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="convert-sharing" className="block text-xs font-medium">
                      Sharing Capacity (Beds)
                    </label>
                    <Select
                      id="convert-sharing"
                      value={convertSharing}
                      onChange={(e) => setConvertSharing(Number(e.target.value))}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8].map((cap) => (
                        <option key={cap} value={cap}>
                          {cap}-Sharing ({cap} bed{cap === 1 ? '' : 's'})
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <label htmlFor="convert-rent" className="block text-xs font-medium">
                      Monthly Rent / Bed (₹)
                    </label>
                    <input
                      id="convert-rent"
                      type="number"
                      min={1000}
                      max={200000}
                      required
                      value={convertRent}
                      onChange={(e) => setConvertRent(Number(e.target.value))}
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  Management rooms have 0 billable beds and are excluded from occupancy and rent billing. Existing beds must have no active students.
                </p>
                <div>
                  <label htmlFor="convert-mgmt-purpose" className="block text-xs font-medium">
                    Internal Purpose
                  </label>
                  <Select
                    id="convert-mgmt-purpose"
                    value={convertPurpose}
                    onChange={(e) => setConvertPurpose(e.target.value as ManagementPurpose)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  >
                    {MANAGEMENT_PURPOSES.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <label htmlFor="convert-mgmt-note" className="block text-xs font-medium">
                    Occupant / Note (Optional)
                  </label>
                  <input
                    id="convert-mgmt-note"
                    maxLength={120}
                    placeholder="e.g. Ramesh – Warden"
                    value={convertNote}
                    onChange={(e) => setConvertNote(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                  />
                </div>
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={convertingRoom}
                onClick={() => setConvertRoomTarget(null)}
                className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={convertingRoom}
                className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
              >
                {convertingRoom
                  ? 'Updating...'
                  : convertRoomTarget.roomCategory === 'MANAGEMENT'
                    ? `Create ${convertSharing} Beds & Make Rentable`
                    : 'Mark as Management Room'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {shiftSwapTarget && activePropId && (
        <ShiftOrSwapBedModal
          open
          onClose={() => setShiftSwapTarget(null)}
          sourcePropertyId={activePropId}
          allProperties={properties.map((p) => ({ id: p.id, name: p.name }))}
          currentRoom={{
            id: shiftSwapTarget.room.id,
            roomNumber: shiftSwapTarget.room.roomNumber,
            isAc: shiftSwapTarget.room.isAc,
            rentPerBed: shiftSwapTarget.room.rentPerBed,
          }}
          currentBed={{
            id: shiftSwapTarget.bed.id,
            bedLabel: shiftSwapTarget.bed.bedLabel,
            effectiveRent: shiftSwapTarget.bed.effectiveRent,
          }}
          sourceTenant={{
            id: shiftSwapTarget.tenant.id,
            name: shiftSwapTarget.tenant.name,
            monthlyRent: shiftSwapTarget.tenant.monthlyRent,
          }}
          onCompleted={async () => {
            await Promise.all([loadProperties(), loadBedMap(activePropId)]);
          }}
        />
      )}

      {rearrangeRoomTarget && activePropId && (
        <RearrangeRoomBedsModal
          open
          onClose={() => setRearrangeRoomTarget(null)}
          propertyId={activePropId}
          room={rearrangeRoomTarget}
          onSaved={async () => {
            await Promise.all([loadProperties(), loadBedMap(activePropId)]);
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Delete "${deleteTarget?.name}"?`}
        description="This permanently hides the hostel from active operations and public listings. Use Move to Closed Hostels if you want to keep past stay records visible."
        confirmLabel="Delete Hostel"
        destructive
        loading={deleting}
        onConfirm={handleDeleteProperty}
        onCancel={() => setDeleteTarget(null)}
      />
    </DashboardLayout>
  );
}
