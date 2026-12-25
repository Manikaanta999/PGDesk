import { Select } from '../../components/ui/Select';
import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Archive,
  BedDouble,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Film,
  Globe,
  History,
  ImagePlus,
  Layers,
  MapPin,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';
import { DashboardLayout } from '../../components/layout/DashboardLayout';
import { HostelAmenitiesRulesEditor } from '../../components/properties/HostelAmenitiesRulesEditor';
import { HostelMediaEditor } from '../../components/properties/HostelMediaEditor';
import { AccessibleModal } from '../../components/ui/AccessibleModal';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { ErrorRetryCard } from '../../components/ui/ErrorRetryCard';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { extractCoordinatesFromMapUrl } from '../../lib/geoRanking';
import { computePublicListingReadiness } from '../../lib/propertyMedia';
import {
  buildBedStatusBreakdown,
  formatBedStatus,
  formatGenderType,
  formatTenantStatus,
} from '../../lib/dashboardHelpers';
import { formatDateIN, formatIndianPhone, formatINR, formatTitleCase } from '../../lib/format';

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
  roomNumber: string;
  roomType: 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM';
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

const BED_STYLE: Record<BedMapBed['status'], { box: string; label: string }> = {
  VACANT: {
    box: 'border-emerald-300 bg-emerald-50/70 text-emerald-950 hover:border-emerald-500 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200',
    label: 'Vacant',
  },
  OCCUPIED: {
    box: 'border-sky-200 bg-sky-50 text-sky-900 hover:border-sky-400 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100',
    label: 'Occupied',
  },
  RESERVED: {
    box: 'border-amber-300 bg-amber-50/80 text-amber-950 hover:border-amber-500 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200',
    label: 'Reserved',
  },
  MAINTENANCE: {
    box: 'border-rose-200 bg-rose-50 text-rose-900 hover:border-rose-400 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200',
    label: 'Maintenance',
  },
};

export function PropertiesPage() {
  const { user, organization } = useAuth();
  const { tHeading } = useLanguage();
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
  const [collapsedFloors, setCollapsedFloors] = useState<Record<number, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [selectedBed, setSelectedBed] = useState<{ bed: BedMapBed; room: BedMapRoom } | null>(null);
  const [bedNotesDraft, setBedNotesDraft] = useState('');

  // Create Hostel Modal
  const [showAddProp, setShowAddProp] = useState(false);
  const [propForm, setPropForm] = useState({
    name: '',
    address: '',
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
  const [resolvingCoords, setResolvingCoords] = useState(false);

  // Edit Hostel Modal
  const [editingProp, setEditingProp] = useState<PropertyItem | null>(null);
  const [editPropForm, setEditPropForm] = useState({
    name: '',
    address: '',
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
  const [roomForm, setRoomForm] = useState({
    floorId: 0,
    roomNumber: '',
    roomType: 'DOUBLE' as 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM',
    isAc: true,
    attachedBath: true,
    rentPerBed: 6000,
    bedCount: 2,
  });

  // Edit existing room attributes (AC/Non-AC, room number, rent, sharing type)
  const [editingRoom, setEditingRoom] = useState<BedMapRoom | null>(null);
  const [editRoomForm, setEditRoomForm] = useState({
    roomNumber: '',
    roomType: 'DOUBLE' as 'SINGLE' | 'DOUBLE' | 'TRIPLE' | 'DORM',
    isAc: true,
    attachedBath: true,
    rentPerBed: 6000,
  });
  const [savingRoomEdit, setSavingRoomEdit] = useState(false);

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
        setRoomForm((rf) => ({ ...rf, floorId: rf.floorId || res.floors[0].id }));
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
      if (el) {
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
          address: editPropForm.address,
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

  const applyCoordsToTarget = (
    target: 'create' | 'edit',
    latitude: number,
    longitude: number
  ) => {
    const latStr = latitude.toFixed(5);
    const lngStr = longitude.toFixed(5);
    if (target === 'create') {
      setPropForm((prev) => ({ ...prev, latitude: latStr, longitude: lngStr }));
    } else {
      setEditPropForm((prev) => ({ ...prev, latitude: latStr, longitude: lngStr }));
    }
  };

  const captureHostelGpsPin = (target: 'create' | 'edit') => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      showToast('GPS is not supported in this browser.', 'error');
      return;
    }
    setResolvingCoords(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        applyCoordsToTarget(target, pos.coords.latitude, pos.coords.longitude);
        setResolvingCoords(false);
        showToast(
          pos.coords.accuracy > 1500
            ? 'Captured approximate browser location. If off, paste a Google Maps link or tap Auto-Find Pin.'
            : 'Captured exact GPS coordinates for Near-Me directory.'
        );
      },
      () => {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            applyCoordsToTarget(target, pos.coords.latitude, pos.coords.longitude);
            setResolvingCoords(false);
            showToast('Captured GPS coordinates.');
          },
          () => {
            setResolvingCoords(false);
            showToast('Could not read GPS location. Paste a Google Maps link or click Auto-Find Pin.', 'error');
          },
          { enableHighAccuracy: false, timeout: 6000, maximumAge: 60000 }
        );
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
    );
  };

  const autoDetectHostelPin = async (
    target: 'create' | 'edit',
    fields: { address: string; locality: string; city: string; landmarks?: string }
  ) => {
    if (!fields.locality.trim() && !fields.address.trim() && !fields.city.trim()) {
      showToast('Enter area, village, or city first.', 'error');
      return;
    }
    setResolvingCoords(true);
    try {
      const qs = new URLSearchParams();
      if (fields.address.trim()) qs.set('address', fields.address.trim());
      if (fields.locality.trim()) qs.set('locality', fields.locality.trim());
      if (fields.city.trim()) qs.set('city', fields.city.trim());
      if (fields.landmarks?.trim()) qs.set('landmarks', fields.landmarks.trim());
      const res = await apiFetch<{ latitude: number; longitude: number; displayName: string }>(
        `/api/properties/geocode?${qs.toString()}`
      );
      applyCoordsToTarget(target, res.latitude, res.longitude);
      showToast(`Pinned location: ${res.displayName}`);
    } catch (err: any) {
      showToast(err.message || 'Could not auto-detect coordinates.', 'error');
    } finally {
      setResolvingCoords(false);
    }
  };

  const handleMapsPastePin = (target: 'create' | 'edit', rawText: string) => {
    const parsed = extractCoordinatesFromMapUrl(rawText);
    if (!parsed) return;
    applyCoordsToTarget(target, parsed.latitude, parsed.longitude);
    showToast('Extracted exact coordinates from Google Maps link!');
  };

  const handleCreateProperty = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const landmarks = propForm.nearbyLandmarksText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
      const res = await apiFetch<{ property: PropertyItem }>('/api/properties', {
        method: 'POST',
        body: JSON.stringify({
          name: propForm.name,
          address: propForm.address,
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
    } catch (err: any) {
      showToast(err.message || 'Failed to create hostel', 'error');
    }
  };

  const handleAddFloor = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePropId) return;
    try {
      await apiFetch(`/api/properties/${activePropId}/floors`, {
        method: 'POST',
        body: JSON.stringify(floorForm),
      });
      showToast('Floor added');
      setShowAddFloor(false);
      await loadBedMap(activePropId);
    } catch (err: any) {
      showToast(err.message || 'Failed to add floor', 'error');
    }
  };

  const handleAddRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activePropId) return;
    try {
      await apiFetch(`/api/properties/${activePropId}/rooms`, {
        method: 'POST',
        body: JSON.stringify(roomForm),
      });
      showToast(`Room ${roomForm.roomNumber} and beds added`);
      setShowAddRoom(false);
      await Promise.all([loadBedMap(activePropId), loadProperties()]);
    } catch (err: any) {
      showToast(err.message || 'Failed to add room', 'error');
    }
  };

  const handleSaveRoomEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRoom || !activePropId || savingRoomEdit) return;
    setSavingRoomEdit(true);
    try {
      await apiFetch(`/api/properties/rooms/${editingRoom.id}`, {
        method: 'PATCH',
        body: JSON.stringify(editRoomForm),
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
    if (!activePropId) return;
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
    try {
      await apiFetch(`/api/properties/${prop.id}/restore`, { method: 'POST' });
      showToast(`"${prop.name}" restored to Active Hostels`);
      await loadProperties();
    } catch (err: any) {
      showToast(err.message || 'Could not restore hostel', 'error');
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

  const toggleFloorCollapse = (floorId: number) => {
    setCollapsedFloors((prev) => ({ ...prev, [floorId]: !prev[floorId] }));
  };

  return (
    <DashboardLayout
      title={tHeading('heading.pageRooms')}
      breadcrumb="Home / My Hostels & Rooms"
      actions={
        user?.role === 'OWNER' ? (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowAddArchivedProp(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
            >
              <History className="h-3.5 w-3.5" />
              <span>Add Old / Closed Hostel</span>
            </button>
            <button
              type="button"
              onClick={() => setShowAddProp(true)}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[#065F46] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Hostel</span>
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-6">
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
        {/* Hostel Summary Cards */}
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {loading
            ? [1, 2].map((i) => (
                <div key={i} className="h-40 animate-pulse rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" />
              ))
            : properties.map((p) => {
                const selected = p.id === activePropId;
                const breakdown = buildBedStatusBreakdown(p.stats);
                return (
                  <div
                    key={p.id}
                    className={`flex flex-col justify-between rounded-xl border p-5 transition-colors ${
                      selected
                        ? 'border-teal-700 bg-white dark:border-teal-500 dark:bg-slate-900'
                        : 'border-slate-200 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700'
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
                        <button
                          type="button"
                          onClick={() => openEditProperty(p)}
                          aria-label={`Edit hostel ${p.name}`}
                          title="Edit Hostel"
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#065F46] dark:hover:bg-slate-800"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        {p.isPublic && (
                          <Link
                            to={`/pg/${p.slug}`}
                            target="_blank"
                            aria-label={`Open public listing for ${p.name}`}
                            title="Open public page"
                            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 hover:text-[#065F46] dark:hover:bg-slate-800"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </Link>
                        )}
                        {user?.role === 'OWNER' && (
                          <>
                            <button
                              type="button"
                              onClick={() => setArchiveTarget(p)}
                              aria-label={`Move ${p.name} to Old / Closed Hostels`}
                              title="Move to Old / Closed Hostels (keep history)"
                              className="rounded p-1.5 text-slate-500 hover:bg-amber-50 hover:text-amber-700 dark:hover:bg-amber-950"
                            >
                              <Archive className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTarget(p)}
                              aria-label={`Delete ${p.name}`}
                              title="Delete Empty Hostel"
                              className="rounded p-1.5 text-slate-500 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-950"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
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

                    {user?.role === 'OWNER' && !p.automationEnabled && (
                      <Link
                        to={`/dashboard/properties/${p.id}/logbook`}
                        className="mt-3 inline-flex min-h-10 items-center justify-center rounded-lg border border-teal-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-teal-800 hover:bg-teal-100 dark:border-teal-900 dark:bg-teal-950/40 dark:text-teal-200"
                      >
                        <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                        Complete existing-hostel setup
                      </Link>
                    )}
                  </div>
                );
              })}
        </div>

        {/* Active Hostel Rooms & Bed-Map */}
        {activeProperty && (
          <div
            id="bed-map"
            className="rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex flex-col justify-between gap-4 border-b border-slate-200 pb-4 sm:flex-row sm:items-center dark:border-slate-800">
              <div>
                <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
                  {activeProperty.name} — {tHeading('heading.sectionBedMap')}
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Tap any bed to check student details, assign a new student, or mark a bed for maintenance.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openEditProperty(activeProperty)}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  <span>Edit Hostel</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFloorForm({ name: `Floor ${floors.length + 1}`, floorNumber: floors.length + 1 });
                    setShowAddFloor(true);
                  }}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <Layers className="h-3.5 w-3.5" />
                  <span>Add Floor</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (floors[0]) setRoomForm((rf) => ({ ...rf, floorId: floors[0].id }));
                    setShowAddRoom(true);
                  }}
                  className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-[#065F46] dark:hover:bg-[#064E3B]"
                >
                  <BedDouble className="h-3.5 w-3.5" />
                  <span>Add Room &amp; Beds</span>
                </button>
              </div>
            </div>

            {/* Color + Text Legend */}
            <div className="mt-4 flex flex-wrap items-center gap-4 text-xs text-slate-600 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded border border-emerald-400 bg-emerald-100 dark:bg-emerald-950" />
                Vacant (Ready to Assign)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded border border-slate-400 bg-slate-200 dark:bg-slate-700" />
                Occupied
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded border border-amber-400 bg-amber-100 dark:bg-amber-950" />
                Reserved
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-3 w-3 rounded border border-red-400 bg-red-100 dark:bg-red-950" />
                Maintenance
              </span>
            </div>

            {/* Collapsible Floors & Rooms Grid */}
            <div className="mt-6 space-y-6">
              {floors.length === 0 ? (
                <p className="py-8 text-center text-sm text-slate-500">
                  No floors added yet. Click &quot;Add Floor&quot; to begin mapping rooms.
                </p>
              ) : (
                floors.map((floor) => {
                  const isCollapsed = Boolean(collapsedFloors[floor.id]);
                  const totalFloorBeds = floor.rooms.reduce((s, r) => s + r.beds.length, 0);
                  const vacantFloorBeds = floor.rooms.reduce(
                    (s, r) => s + r.beds.filter((b) => b.status === 'VACANT').length,
                    0
                  );
                  return (
                    <div
                      key={floor.id}
                      className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 dark:border-slate-800 dark:bg-slate-950/30"
                    >
                      <button
                        type="button"
                        aria-expanded={!isCollapsed}
                        onClick={() => toggleFloorCollapse(floor.id)}
                        className="flex w-full items-center justify-between gap-3 text-left"
                      >
                        <div className="flex items-center gap-2">
                          {isCollapsed ? (
                            <ChevronRight className="h-4 w-4 text-slate-500" />
                          ) : (
                            <ChevronDown className="h-4 w-4 text-slate-500" />
                          )}
                          <h3 className="font-display text-base font-semibold text-slate-900 dark:text-white">
                            {floor.name}
                          </h3>
                        </div>
                        <span className="text-xs font-medium text-slate-500 tabular-nums dark:text-slate-400">
                          {floor.rooms.length} {floor.rooms.length === 1 ? 'room' : 'rooms'} · {vacantFloorBeds} empty of {totalFloorBeds} beds
                        </span>
                      </button>

                      {!isCollapsed && (
                        <div className="mt-4">
                          {floor.rooms.length === 0 ? (
                            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-slate-200 p-4 dark:border-slate-800">
                              <p className="text-sm text-slate-600 dark:text-slate-300">No rooms on this floor yet.</p>
                              <button
                                type="button"
                                onClick={() => {
                                  setRoomForm((form) => ({ ...form, floorId: floor.id }));
                                  setShowAddRoom(true);
                                }}
                                className="pg-btn-primary min-h-10 px-3 py-2 text-xs"
                              >
                                <Plus className="h-3.5 w-3.5" />
                                Add Room to Floor
                              </button>
                            </div>
                          ) : (
                            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
                              {floor.rooms.map((room) => (
                                <div
                                  key={room.id}
                                  className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
                                >
                                  <div className="flex items-start justify-between gap-2 pb-3">
                                    <div>
                                      <p className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                                        Room {room.roomNumber}
                                      </p>
                                      <p className="text-xs text-slate-500 dark:text-slate-400">
                                        {room.roomType} · {room.isAc ? 'AC' : 'Non-AC'} · {room.attachedBath ? 'Attached Bath' : 'Common Bath'} · {formatINR(room.rentPerBed)}
                                      </p>
                                    </div>
                                    <div className="flex flex-wrap items-center justify-end gap-1">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setEditingRoom(room);
                                          setEditRoomForm({
                                            roomNumber: room.roomNumber,
                                            roomType: room.roomType,
                                            isAc: room.isAc,
                                            attachedBath: room.attachedBath,
                                            rentPerBed: room.rentPerBed,
                                          });
                                        }}
                                        aria-label={`Edit Room ${room.roomNumber}`}
                                        title="Edit room details & AC/Non-AC"
                                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                                      >
                                        <Pencil className="h-3 w-3" />
                                        <span>Edit</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setCapacityRoom(room);
                                          setCapacityDraft(room.capacity);
                                        }}
                                        aria-label={`Set capacity for Room ${room.roomNumber}`}
                                        title="Set room capacity"
                                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                                      >
                                        <Layers className="h-3 w-3" />
                                        <span>Beds</span>
                                      </button>
                                    </div>
                                  </div>

                                  <div className="mb-3">
                                    <span className="inline-flex rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-semibold text-sky-800 dark:border-sky-900 dark:bg-sky-950/50 dark:text-sky-200">
                                      {room.occupiedBeds} / {room.capacity} Beds Occupied ·{' '}
                                      {room.beds.filter((bed) => bed.status === 'VACANT').length} Vacant
                                    </span>
                                  </div>

                                  <div className="grid grid-cols-1 gap-2">
                                    {room.beds.map((bed) => {
                                      const st = BED_STYLE[bed.status];
                                      return (
                                        <button
                                          key={bed.id}
                                          type="button"
                                          onClick={() => {
                                            setBedNotesDraft(bed.notes || '');
                                            setSelectedBed({ bed, room });
                                          }}
                                          className={`flex min-h-[44px] items-center justify-between rounded-lg border px-3 py-2.5 text-left text-xs transition-colors ${st.box}`}
                                        >
                                          <div className="min-w-0">
                                            <p className="font-mono font-semibold">{bed.bedLabel}</p>
                                            <p className="truncate opacity-85">
                                              {bed.tenant
                                                ? formatTitleCase(bed.tenant.name)
                                                : bed.status === 'VACANT'
                                                  ? 'Ready to assign'
                                                  : st.label}
                                            </p>
                                          </div>
                                          <span
                                            className={`shrink-0 font-mono text-[11px] font-semibold ${
                                              bed.tenant?.status === 'NOTICE'
                                                ? 'text-amber-700 dark:text-amber-400'
                                                : ''
                                            }`}
                                          >
                                            {bed.status === 'VACANT' ? (
                                              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-white px-2 py-1 text-emerald-800 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300">
                                                + Assign <ChevronRight className="h-3.5 w-3.5" />
                                              </span>
                                            ) : bed.tenant?.status === 'NOTICE' ? (
                                              'On Notice'
                                            ) : (
                                              st.label
                                            )}
                                          </span>
                                        </button>
                                      );
                                    })}
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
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
                        onClick={() => void handleRestoreProperty(p)}
                        className="ml-auto inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-white dark:border-slate-700 dark:text-slate-300"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Restore
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Bed Detail Panel Modal */}
      {selectedBed && (
        <AccessibleModal
          open
          onClose={() => setSelectedBed(null)}
          ariaLabel={`${selectedBed.bed.bedLabel} · Room ${selectedBed.room.roomNumber}`}
        >
          <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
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
                className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {selectedBed.bed.tenant ? (
              <div className="mt-5 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm dark:border-slate-800 dark:bg-slate-950">
                <div className="flex items-center justify-between">
                  <p className="font-semibold text-slate-900 dark:text-white">
                    {formatTitleCase(selectedBed.bed.tenant.name)}
                  </p>
                  <span className="text-xs font-semibold text-[#065F46] dark:text-emerald-400">
                    {formatTenantStatus(selectedBed.bed.tenant.status)}
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Phone: {formatIndianPhone(selectedBed.bed.tenant.phone)} · Rent:{' '}
                  {formatINR(selectedBed.bed.tenant.monthlyRent)}/mo
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Joined: {formatDateIN(selectedBed.bed.tenant.joinDate)}
                </p>
                <div className="grid gap-2 pt-2 sm:grid-cols-2">
                  <Link
                    to={`/dashboard/tenants/${selectedBed.bed.tenant.id}`}
                    className="inline-flex min-h-[40px] items-center justify-center rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
                  >
                    View Student Details
                  </Link>
                  <Link
                    to={`/dashboard/tenants/${selectedBed.bed.tenant.id}?moveOut=1`}
                    className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    Release Bed (Move Out)
                  </Link>
                </div>
              </div>
            ) : (
              <div className="mt-5 space-y-4">
                <p className="text-sm text-slate-600 dark:text-slate-300">
                  Current Status:{' '}
                  <span className="font-semibold">{formatBedStatus(selectedBed.bed.status)}</span>
                </p>

                {(selectedBed.bed.status === 'VACANT' || selectedBed.bed.status === 'RESERVED') && (
                  <button
                    type="button"
                    onClick={() =>
                      navigate(
                        `/dashboard/tenants?new=1&propertyId=${activePropId}&bedId=${selectedBed.bed.id}&rent=${selectedBed.bed.effectiveRent}`
                      )
                    }
                    className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-lg bg-[#065F46] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#064E3B]"
                  >
                    <UserPlus className="h-4 w-4" />
                    <span>Assign Student to {selectedBed.bed.bedLabel}</span>
                  </button>
                )}

                <div>
                  <label className="block text-xs font-medium text-slate-600 dark:text-slate-400">
                    Bed Note (Optional)
                  </label>
                  <input
                    value={bedNotesDraft}
                    onChange={(e) => setBedNotesDraft(e.target.value)}
                    placeholder="e.g., Fan repair in progress / Reserved for Ravi"
                    className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>

                <div>
                  <p className="mb-2 text-xs font-medium text-slate-500">Change Bed Status</p>
                  <div className="grid grid-cols-3 gap-2">
                    <button
                      type="button"
                      onClick={() => handleBedStatusChange(selectedBed.bed.id, 'VACANT')}
                      disabled={selectedBed.bed.status === 'VACANT'}
                      className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      Mark Vacant
                    </button>
                    <button
                      type="button"
                      onClick={() => handleBedStatusChange(selectedBed.bed.id, 'RESERVED')}
                      disabled={selectedBed.bed.status === 'RESERVED'}
                      className="rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                    >
                      Reserved
                    </button>
                    <button
                      type="button"
                      onClick={() => handleBedStatusChange(selectedBed.bed.id, 'MAINTENANCE')}
                      disabled={selectedBed.bed.status === 'MAINTENANCE'}
                      className="rounded-lg border border-red-200 px-2.5 py-2 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-40 dark:border-red-900 dark:text-red-400 dark:hover:bg-red-950"
                    >
                      Maintenance
                    </button>
                  </div>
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
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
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
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-[#065F46] hover:bg-emerald-50 dark:border-slate-700 dark:text-emerald-300"
                  >
                    <span>Live Page</span>
                    <ExternalLink className="h-3 w-3" />
                  </Link>
                )}
                <button type="button" onClick={() => setEditingProp(null)} aria-label="Close edit hostel modal">
                  <X className="h-4 w-4" />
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
                <label className="block text-xs font-medium">Street Address *</label>
                <input
                  required
                  value={editPropForm.address}
                  onChange={(e) => setEditPropForm({ ...editPropForm, address: e.target.value })}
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
              <div className="sm:col-span-2 rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold">GPS Location Pin (Near Me Search)</span>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={resolvingCoords}
                      onClick={() =>
                        autoDetectHostelPin('edit', {
                          address: editPropForm.address,
                          locality: editPropForm.locality,
                          city: editPropForm.city,
                          landmarks: editPropForm.nearbyLandmarksText,
                        })
                      }
                      className="text-xs font-semibold text-cyan-700 hover:underline disabled:opacity-50 dark:text-cyan-400"
                    >
                      {resolvingCoords ? 'Finding...' : 'Auto-Find from Village / Address'}
                    </button>
                    <button
                      type="button"
                      disabled={resolvingCoords}
                      onClick={() => captureHostelGpsPin('edit')}
                      className="text-xs font-semibold text-[#065F46] hover:underline disabled:opacity-50 dark:text-emerald-400"
                    >
                      Capture Current GPS
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  placeholder="Optional: Paste Google Maps link or coordinates (e.g. .../@16.233,80.549)"
                  onChange={(e) => handleMapsPastePin('edit', e.target.value)}
                  className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <input
                    value={editPropForm.latitude}
                    onChange={(e) => setEditPropForm({ ...editPropForm, latitude: e.target.value })}
                    placeholder="Latitude (e.g., 16.2330)"
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    value={editPropForm.longitude}
                    onChange={(e) => setEditPropForm({ ...editPropForm, longitude: e.target.value })}
                    placeholder="Longitude (e.g., 80.5498)"
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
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
                            className={`min-h-[34px] min-w-[40px] rounded-lg border px-2.5 py-1 font-mono text-xs font-bold transition-colors ${
                              selected
                                ? 'border-[#065F46] bg-[#065F46] text-white dark:border-emerald-500 dark:bg-emerald-600'
                                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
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
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingPropEdit}
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
              >
                {savingPropEdit ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Edit Room Details Modal */}
      {editingRoom && (
        <AccessibleModal
          open
          busy={savingRoomEdit}
          onClose={() => setEditingRoom(null)}
          ariaLabel={`Edit Room ${editingRoom.roomNumber}`}
        >
          <form
            onSubmit={handleSaveRoomEdit}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold">Edit Room {editingRoom.roomNumber}</h3>
              <button type="button" onClick={() => setEditingRoom(null)} aria-label="Close modal">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium">Room Number *</label>
                <input
                  required
                  value={editRoomForm.roomNumber}
                  onChange={(e) => setEditRoomForm({ ...editRoomForm, roomNumber: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Sharing Type</label>
                <Select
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
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingRoomEdit}
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
              >
                {savingRoomEdit ? 'Saving...' : 'Save Room Changes'}
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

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
            className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-3">
              <h3 className="font-display text-lg font-semibold">Room {capacityRoom.roomNumber} Capacity</h3>
              <button type="button" onClick={() => setCapacityRoom(null)} aria-label="Close modal">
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
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCapacityRoom(null)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingCapacity}
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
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
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-4">
              <h3 className="font-display text-lg font-semibold">Add New Hostel</h3>
              <button type="button" onClick={() => setShowAddProp(false)} aria-label="Close modal">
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
                <label className="block text-xs font-medium">Street Address *</label>
                <input
                  required
                  value={propForm.address}
                  onChange={(e) => setPropForm({ ...propForm, address: e.target.value })}
                  placeholder="4th Lane, Arundelpet"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Area / Locality *</label>
                <input
                  required
                  value={propForm.locality}
                  onChange={(e) => setPropForm({ ...propForm, locality: e.target.value })}
                  placeholder="e.g., Brodipet"
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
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
              <div className="sm:col-span-2 rounded-lg border border-slate-200/80 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-950/60">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold">Exact Location Pin (Near Me Search)</span>
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={resolvingCoords}
                      onClick={() =>
                        autoDetectHostelPin('create', {
                          address: propForm.address,
                          locality: propForm.locality,
                          city: propForm.city,
                          landmarks: propForm.nearbyLandmarksText,
                        })
                      }
                      className="text-xs font-semibold text-cyan-700 hover:underline disabled:opacity-50 dark:text-cyan-400"
                    >
                      {resolvingCoords ? 'Finding...' : 'Auto-Find from Village / Address'}
                    </button>
                    <button
                      type="button"
                      disabled={resolvingCoords}
                      onClick={() => captureHostelGpsPin('create')}
                      className="text-xs font-semibold text-[#065F46] hover:underline disabled:opacity-50 dark:text-emerald-400"
                    >
                      Capture Current GPS
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  placeholder="Optional: Paste Google Maps link (auto-extracts pin) — or leave blank to auto-detect on save"
                  onChange={(e) => handleMapsPastePin('create', e.target.value)}
                  className="mt-2 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                />
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <input
                    value={propForm.latitude}
                    onChange={(e) => setPropForm({ ...propForm, latitude: e.target.value })}
                    placeholder="Latitude (optional)"
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                  <input
                    value={propForm.longitude}
                    onChange={(e) => setPropForm({ ...propForm, longitude: e.target.value })}
                    placeholder="Longitude (optional)"
                    className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>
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
                              ? 'border-[#065F46] bg-[#065F46] text-white dark:border-emerald-500 dark:bg-emerald-600'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'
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
            <div className="mt-6 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddProp(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B]"
              >
                Create Hostel
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Add Floor Modal */}
      {showAddFloor && (
        <AccessibleModal
          open
          onClose={() => setShowAddFloor(false)}
          ariaLabel="Add Floor"
        >
          <form
            onSubmit={handleAddFloor}
            className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h3 className="font-display text-lg font-semibold">Add Floor</h3>
            <div className="mt-4 space-y-3">
              <div>
                <label className="block text-xs font-medium">Floor Name</label>
                <input
                  required
                  value={floorForm.name}
                  onChange={(e) => setFloorForm({ ...floorForm, name: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Floor Number</label>
                <input
                  type="number"
                  required
                  value={floorForm.floorNumber}
                  onChange={(e) => setFloorForm({ ...floorForm, floorNumber: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={() => setShowAddFloor(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700">
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white">
                Add Floor
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {/* Add Room Modal */}
      {showAddRoom && (
        <AccessibleModal
          open
          onClose={() => setShowAddRoom(false)}
          ariaLabel="Add Room and Auto-Create Beds"
        >
          <form
            onSubmit={handleAddRoom}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <h3 className="font-display text-lg font-semibold">Add Room &amp; Auto-Create Beds</h3>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium">Floor</label>
                <Select
                  value={roomForm.floorId}
                  onChange={(e) => setRoomForm({ ...roomForm, floorId: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  {floors.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium">Room Number</label>
                <input
                  required
                  placeholder="e.g., 401"
                  value={roomForm.roomNumber}
                  onChange={(e) => setRoomForm({ ...roomForm, roomNumber: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Sharing Type</label>
                <Select
                  value={roomForm.roomType}
                  onChange={(e) => {
                    const rt = e.target.value as any;
                    const count = rt === 'SINGLE' ? 1 : rt === 'DOUBLE' ? 2 : rt === 'TRIPLE' ? 3 : 4;
                    setRoomForm({ ...roomForm, roomType: rt, bedCount: count });
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                >
                  <option value="SINGLE">Single</option>
                  <option value="DOUBLE">Double</option>
                  <option value="TRIPLE">Triple</option>
                  <option value="DORM">Dorm</option>
                </Select>
              </div>
              <div>
                <label className="block text-xs font-medium">Room Capacity (Beds)</label>
                <input
                  type="number"
                  required
                  min={1}
                  max={8}
                  value={roomForm.bedCount}
                  onChange={(e) => setRoomForm({ ...roomForm, bedCount: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-mono dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <div>
                <label className="block text-xs font-medium">Monthly Rent / Bed (₹)</label>
                <input
                  type="number"
                  required
                  value={roomForm.rentPerBed}
                  onChange={(e) => setRoomForm({ ...roomForm, rentPerBed: Number(e.target.value) })}
                  className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-950"
                />
              </div>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={roomForm.isAc}
                  onChange={(e) => setRoomForm({ ...roomForm, isAc: e.target.checked })}
                />
                <span>Air Conditioned (AC)</span>
              </label>
              <label className="flex items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={roomForm.attachedBath}
                  onChange={(e) => setRoomForm({ ...roomForm, attachedBath: e.target.checked })}
                />
                <span>Attached Bathroom</span>
              </label>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button type="button" onClick={() => setShowAddRoom(false)} className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700">
                Cancel
              </button>
              <button type="submit" className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white">
                Create Room &amp; {roomForm.bedCount} Beds
              </button>
            </div>
          </form>
        </AccessibleModal>
      )}

      {showAddArchivedProp && (
        <AccessibleModal
          open
          busy={savingArchivedProp}
          onClose={() => setShowAddArchivedProp(false)}
          ariaLabel="Add Old or Closed Hostel"
        >
          <form
            onSubmit={(e) => void handleCreateArchivedProperty(e)}
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between pb-3">
              <div>
                <h3 className="font-display text-lg font-semibold">Add Old / Closed Hostel</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Saved as archived for previous stays only — never billed or published.
                </p>
              </div>
              <button type="button" onClick={() => setShowAddArchivedProp(false)} aria-label="Close modal">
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
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium dark:border-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingArchivedProp}
                className="rounded-lg bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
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
