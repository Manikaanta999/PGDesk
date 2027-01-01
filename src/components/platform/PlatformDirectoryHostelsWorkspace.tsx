import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Film,
  ImagePlus,
  Mail,
  MapPin,
  Pencil,
  Plus,
  Search,
  Send,
  ShieldAlert,
  Star,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { ExactLocationPinField } from '../properties/ExactLocationPinField';
import { HostelMediaEditor } from '../properties/HostelMediaEditor';
import { AccessibleModal } from '../ui/AccessibleModal';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { DuplicateConflictBanner } from '../ui/DuplicateConflictBanner';
import { EmptyState } from '../ui/EmptyState';
import { ErrorRetryCard } from '../ui/ErrorRetryCard';
import { PageSkeleton } from '../ui/PageSkeleton';
import { Select } from '../ui/Select';
import { useToast } from '../../context/ToastContext';
import { apiFetch } from '../../lib/api';
import { createClientIdempotencyKey, type DuplicateConflictInfo, parseDuplicateConflict } from '../../lib/duplicateProtection';
import {
  deleteUploadedFile,
  uploadFileWithProgress,
} from '../../lib/fileUpload';
import {
  getReplacedPersistedFileIds,
  getUncommittedUploadedFileIds,
} from '../../lib/fileUploadClient';
import { FILE_CATEGORY_POLICIES, validateClientFile } from '../../lib/fileValidation';
import { formatDateTimeIST, formatINR } from '../../lib/format';
import { extractCoordinatesFromMapUrl } from '../../lib/geoRanking';
import { RATING_FEATURES, type SubFeatureRatings } from '../../lib/ratingPolicy';
import {
  extractUploadedFileIdFromPath,
  resolveExternalVideoEmbed,
  toPublicPropertyMediaUrl,
} from '../../lib/propertyMedia';

const DEFAULT_DIRECTORY_FALLBACK_PHOTO = '/src/assets/images/hero_pg_coliving_1794584162558.jpg';

function resolveDirectoryPreviewUrl(
  propertyId: number,
  rawUrl: string,
  claimStatus: 'UNCLAIMED' | 'CLAIMED' | 'CONFIGURED'
): string {
  const fileId = extractUploadedFileIdFromPath(rawUrl);
  if (fileId !== null) {
    return claimStatus === 'UNCLAIMED'
      ? `/api/platform/directory-hostels/${propertyId}/media/${fileId}`
      : toPublicPropertyMediaUrl(rawUrl);
  }
  return rawUrl;
}

function extractPincode(rawAddress: string): string {
  const m = String(rawAddress || '').match(/\b([1-9]\d{5})\b/);
  return m ? m[1] : '';
}

function appendPincodeIfMissing(address: string, pincode: string): string {
  const cleanAddr = address.trim();
  const cleanPin = pincode.replace(/\D/g, '').slice(0, 6);
  if (!cleanPin) return cleanAddr;
  if (!cleanAddr) return cleanPin;
  if (cleanAddr.includes(cleanPin)) return cleanAddr;
  return `${cleanAddr}, ${cleanPin}`;
}

interface DirectoryHostelRow {
  id: number;
  organizationId: number;
  name: string;
  slug: string;
  address: string;
  locality: string;
  city: string;
  latitude?: number | null;
  longitude?: number | null;
  genderType: 'BOYS' | 'GIRLS' | 'COED';
  nearbyLandmarks: string[];
  amenities: string[];
  photos?: string[];
  videos?: string[];
  description: string;
  roomPricingSummary: Array<{ sharingType: string; monthlyRent: number; acAvailable?: boolean }>;
  isPublic: boolean;
  listingOrigin: string;
  ownerClaimStatus: 'UNCLAIMED' | 'CLAIMED' | 'CONFIGURED';
  ownerConfiguredAt: string | null;
  accountTier: string;
  createdAt: string;
}

interface HostelClaimRequestRow {
  id: number;
  propertyId: number;
  organizationId: number;
  propertyName: string;
  propertySlug: string;
  locality: string;
  city: string;
  claimantName: string;
  claimantEmail: string;
  claimantPhone: string;
  verificationNote: string;
  requestedAccountTier: 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE';
  status: 'PENDING' | 'INVITATION_SENT' | 'APPROVED' | 'REJECTED';
  createdAt: string;
}

interface PendingHeldReviewRow {
  id: number;
  propertyId: number;
  propertyName: string;
  propertySlug: string;
  locality: string;
  city: string;
  reviewerName: string;
  stayDurationLabel: string;
  rating: number;
  exactOverall: number;
  subRatings: SubFeatureRatings | null;
  anomalyReason: string;
  title: string;
  comment: string;
  isVerifiedStay: boolean;
  moderationStatus: string;
  createdAt: string;
}

const inputClass =
  'mt-1 min-h-[40px] w-full rounded-xl border border-slate-200 bg-[#FAFCFB] px-3 py-2 text-sm text-slate-900 focus:border-emerald-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:focus:bg-slate-950';

export function PlatformDirectoryHostelsWorkspace() {
  const { showToast } = useToast();
  const [hostels, setHostels] = useState<DirectoryHostelRow[]>([]);
  const [totalHostels, setTotalHostels] = useState<number>(0);
  const [claims, setClaims] = useState<HostelClaimRequestRow[]>([]);
  const [pendingReviews, setPendingReviews] = useState<PendingHeldReviewRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchingHostels, setSearchingHostels] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'hostels' | 'claims' | 'reviews'>('hostels');

  // Create Hostel Form
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createStatusText, setCreateStatusText] = useState<string | null>(null);
  const [pendingCreatePhotos, setPendingCreatePhotos] = useState<Array<{ file: File; previewUrl: string }>>([]);
  const [pendingCreateVideos, setPendingCreateVideos] = useState<File[]>([]);
  const [createExternalVideoDraft, setCreateExternalVideoDraft] = useState('');
  const [createExternalVideos, setCreateExternalVideos] = useState<string[]>([]);
  const [form, setForm] = useState({
    name: '',
    locality: '',
    city: '',
    pincode: '',
    address: '',
    latitude: '',
    longitude: '',
    genderType: 'BOYS' as 'BOYS' | 'GIRLS' | 'COED',
    landmarksText: '',
    indicativeRentMin: '',
    indicativeRentMax: '',
    description: '',
    isPublic: true,
  });

  // Edit Unclaimed Hostel & Media Modal
  const [editingHostel, setEditingHostel] = useState<DirectoryHostelRow | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editInitialMediaUrls, setEditInitialMediaUrls] = useState<string[]>([]);
  const [editForm, setEditForm] = useState({
    name: '',
    locality: '',
    city: '',
    pincode: '',
    address: '',
    latitude: '',
    longitude: '',
    genderType: 'BOYS' as 'BOYS' | 'GIRLS' | 'COED',
    landmarksText: '',
    indicativeRentMin: '',
    indicativeRentMax: '',
    description: '',
    photos: [] as string[],
    videos: [] as string[],
    isPublic: true,
  });

  // Activation / Handover Modal
  const [activationTarget, setActivationTarget] = useState<{
    propertyId: number;
    hostelName: string;
    locality: string;
    city: string;
    claimId?: number;
  } | null>(null);
  const [activationForm, setActivationForm] = useState({
    ownerName: '',
    ownerEmail: '',
    ownerPhone: '',
    accountTier: 'LISTING_ONLY' as 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE',
  });
  const [sendingActivation, setSendingActivation] = useState(false);
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DirectoryHostelRow | null>(null);
  const [deletingHostel, setDeletingHostel] = useState(false);

  // Bulk CSV / JSON Importer Modal
  const [bulkImportOpen, setBulkImportOpen] = useState(false);
  const [bulkCsvText, setBulkCsvText] = useState('');
  const [bulkDefaultCity, setBulkDefaultCity] = useState('');
  const [bulkDefaultLocality, setBulkDefaultLocality] = useState('');
  const [bulkDefaultLandmark, setBulkDefaultLandmark] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkPreview, setBulkPreview] = useState<{
    stats: {
      acceptedCount: number;
      junkFilteredCount: number;
      closedFilteredCount: number;
      duplicateInBatchCount: number;
      duplicateInDbCount: number;
      invalidCount: number;
    };
    accepted: Array<{ name: string; locality: string; city: string; genderType: string }>;
  } | null>(null);

  const debouncedSearchRef = useRef('');
  debouncedSearchRef.current = debouncedSearch;
  const didMountSearchRef = useRef(false);

  const loadData = useCallback(async (qOverride?: string) => {
    setLoading(true);
    try {
      const q = (qOverride ?? debouncedSearchRef.current).trim();
      const qs = q ? `?q=${encodeURIComponent(q)}` : '';
      const [res, heldRes] = await Promise.all([
        apiFetch<{
          totalHostels?: number;
          hostels: DirectoryHostelRow[];
          claimRequests: HostelClaimRequestRow[];
        }>(`/api/platform/directory-hostels${qs}`),
        apiFetch<{ reviews: PendingHeldReviewRow[] }>(
          '/api/platform/directory-hostels/reviews/pending'
        ).catch(() => ({ reviews: [] })),
      ]);
      setHostels(res.hostels);
      setTotalHostels(typeof res.totalHostels === 'number' ? res.totalHostels : res.hostels.length);
      setClaims(res.claimRequests);
      setPendingReviews(heldRes.reviews);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load curated directory hostels.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    if (!didMountSearchRef.current) {
      didMountSearchRef.current = true;
      return;
    }
    let cancelled = false;
    const fetchSearch = async () => {
      setSearchingHostels(true);
      try {
        const qs = debouncedSearch ? `?q=${encodeURIComponent(debouncedSearch)}` : '';
        const res = await apiFetch<{
          totalHostels?: number;
          hostels: DirectoryHostelRow[];
        }>(`/api/platform/directory-hostels${qs}`);
        if (!cancelled) {
          setHostels(res.hostels);
          if (typeof res.totalHostels === 'number') {
            setTotalHostels(res.totalHostels);
          }
        }
      } catch {
        // Keep current loaded list if background search fails transiently
      } finally {
        if (!cancelled) setSearchingHostels(false);
      }
    };
    void fetchSearch();
    return () => {
      cancelled = true;
    };
  }, [debouncedSearch]);

  const handleBulkPreviewOrImport = async (dryRun: boolean) => {
    if (!bulkCsvText.trim() || bulkBusy) {
      showToast('Paste or upload a CSV file first.', 'error');
      return;
    }
    setBulkBusy(true);
    try {
      const res = await apiFetch<{
        dryRun: boolean;
        insertedCount?: number;
        message?: string;
        stats: {
          acceptedCount: number;
          junkFilteredCount: number;
          closedFilteredCount: number;
          duplicateInBatchCount: number;
          duplicateInDbCount: number;
          invalidCount: number;
        };
        accepted?: Array<{ name: string; locality: string; city: string; genderType: string }>;
      }>('/api/platform/directory-hostels/import', {
        method: 'POST',
        body: JSON.stringify({
          csvText: bulkCsvText,
          defaultCity: bulkDefaultCity.trim() || undefined,
          defaultLocality: bulkDefaultLocality.trim() || undefined,
          defaultLandmark: bulkDefaultLandmark.trim() || undefined,
          dryRun,
        }),
      });
      if (dryRun) {
        setBulkPreview({
          stats: res.stats,
          accepted: res.accepted ?? [],
        });
      } else {
        showToast(res.message || `Imported ${res.insertedCount ?? 0} hostels cleanly.`);
        setBulkImportOpen(false);
        setBulkCsvText('');
        setBulkPreview(null);
        await loadData();
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Bulk import failed', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [moderatingId, setModeratingId] = useState<number | null>(null);
  const [rejectingClaimId, setRejectingClaimId] = useState<number | null>(null);
  const [createConflict, setCreateConflict] = useState<DuplicateConflictInfo | null>(null);
  const createKeyRef = useRef<string | null>(null);
  const createInFlightRef = useRef(false);
  const toggleInFlightRef = useRef<number | null>(null);
  const moderateInFlightRef = useRef<number | null>(null);
  const rejectClaimInFlightRef = useRef<number | null>(null);

  const handleModerateReview = async (reviewId: number, action: 'APPROVE' | 'HIDE') => {
    if (moderateInFlightRef.current === reviewId || moderatingId === reviewId) return;
    moderateInFlightRef.current = reviewId;
    setModeratingId(reviewId);
    try {
      await apiFetch(`/api/platform/directory-hostels/reviews/${reviewId}/moderate`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      setPendingReviews((prev) => prev.filter((r) => r.id !== reviewId));
      showToast(
        action === 'APPROVE'
          ? 'Rating approved and published.'
          : 'Suspicious rating hidden permanently.'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not moderate rating', 'error');
    } finally {
      moderateInFlightRef.current = null;
      setModeratingId(null);
    }
  };

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const resetCreateForm = () => {
    for (const item of pendingCreatePhotos) {
      if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(item.previewUrl);
      }
    }
    setPendingCreatePhotos([]);
    setPendingCreateVideos([]);
    setCreateExternalVideoDraft('');
    setCreateExternalVideos([]);
    setCreateStatusText(null);
    setCreateConflict(null);
    createKeyRef.current = null;
    setForm({
      name: '',
      locality: '',
      city: '',
      pincode: '',
      address: '',
      latitude: '',
      longitude: '',
      genderType: 'BOYS',
      landmarksText: '',
      indicativeRentMin: '',
      indicativeRentMax: '',
      description: '',
      isPublic: true,
    });
  };

  const handleSelectCreatePhotos = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remaining = 6 - pendingCreatePhotos.length;
    if (remaining <= 0) {
      showToast('Maximum 6 hostel photos allowed.', 'error');
      return;
    }
    const next: Array<{ file: File; previewUrl: string }> = [];
    for (const file of Array.from(files).slice(0, remaining)) {
      const check = validateClientFile(
        { name: file.name, size: Math.min(file.size, 1024), type: file.type },
        'PROPERTY_IMAGE'
      );
      if (!check.valid) {
        showToast(check.error, 'error');
        continue;
      }
      const previewUrl =
        typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(file)
          : '';
      next.push({ file, previewUrl });
    }
    if (next.length > 0) {
      setPendingCreatePhotos((prev) => [...prev, ...next].slice(0, 6));
    }
  };

  const handleSelectCreateVideo = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (pendingCreateVideos.length + createExternalVideos.length >= 2) {
      showToast('Maximum 2 walkthrough videos allowed.', 'error');
      return;
    }
    const check = validateClientFile(file, 'PROPERTY_VIDEO');
    if (!check.valid) {
      showToast(check.error, 'error');
      return;
    }
    setPendingCreateVideos((prev) => [...prev, file].slice(0, 2));
  };

  const handleAddCreateExternalVideo = () => {
    const trimmed = createExternalVideoDraft.trim();
    if (!trimmed) return;
    if (pendingCreateVideos.length + createExternalVideos.length >= 2) {
      showToast('Maximum 2 walkthrough videos allowed.', 'error');
      return;
    }
    const resolved = resolveExternalVideoEmbed(trimmed);
    if (!resolved) {
      showToast(
        'Enter a valid YouTube, Shorts, Instagram Reel, Vimeo, Drive, or MP4 link.',
        'error'
      );
      return;
    }
    if (!createExternalVideos.includes(trimmed)) {
      setCreateExternalVideos((prev) => [...prev, trimmed]);
    }
    setCreateExternalVideoDraft('');
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (creating || createInFlightRef.current) return;
    createInFlightRef.current = true;
    const idempotencyKey = createKeyRef.current ?? createClientIdempotencyKey('dir');
    createKeyRef.current = idempotencyKey;
    setCreating(true);
    setCreateConflict(null);
    try {
      const landmarks = form.landmarksText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
      const minRent = Number(form.indicativeRentMin || 0);
      const maxRent = Number(form.indicativeRentMax || 0);
      const hasLocalMediaToUpload =
        pendingCreatePhotos.length > 0 || pendingCreateVideos.length > 0;

      setCreateStatusText('Creating hostel record...');
      const createdRes = await apiFetch<{ hostel: DirectoryHostelRow }>(
        '/api/platform/directory-hostels',
        {
          method: 'POST',
          headers: { 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify({
            name: form.name.trim(),
            locality: form.locality.trim(),
            city: form.city.trim(),
            address: appendPincodeIfMissing(form.address, form.pincode),
            latitude: form.latitude.trim() ? Number(form.latitude) : null,
            longitude: form.longitude.trim() ? Number(form.longitude) : null,
            genderType: form.genderType,
            nearbyLandmarks: landmarks,
            indicativeRentMin: Number.isFinite(minRent) ? Math.max(0, Math.round(minRent)) : 0,
            indicativeRentMax: Number.isFinite(maxRent) ? Math.max(0, Math.round(maxRent)) : 0,
            description: form.description.trim(),
            videos: createExternalVideos,
            // Hold visibility off until media files finish uploading directly to this hostel's org
            isPublic: hasLocalMediaToUpload ? false : form.isPublic,
            idempotencyKey,
          }),
        }
      );
      createKeyRef.current = null;

      if (hasLocalMediaToUpload) {
        const propId = createdRes.hostel.id;
        const endpoints = {
          presignUrl: `/api/platform/directory-hostels/${propId}/media/presign`,
          confirmUrl: `/api/platform/directory-hostels/${propId}/media/confirm`,
          uploadUrl: `/api/platform/directory-hostels/${propId}/media/upload`,
          deleteUrlBase: `/api/platform/directory-hostels/${propId}/media`,
        };
        const uploadedPhotos: string[] = [];
        const uploadedVideos: string[] = [...createExternalVideos];

        for (let i = 0; i < pendingCreatePhotos.length; i += 1) {
          setCreateStatusText(`Uploading photo ${i + 1} of ${pendingCreatePhotos.length}...`);
          const uploaded = await uploadFileWithProgress({
            file: pendingCreatePhotos[i].file,
            category: 'PROPERTY_IMAGE',
            endpoints,
          });
          uploadedPhotos.push(uploaded.url);
        }

        for (let i = 0; i < pendingCreateVideos.length; i += 1) {
          setCreateStatusText(`Uploading video ${i + 1} of ${pendingCreateVideos.length}...`);
          const uploaded = await uploadFileWithProgress({
            file: pendingCreateVideos[i],
            category: 'PROPERTY_VIDEO',
            endpoints,
          });
          uploadedVideos.push(uploaded.url);
        }

        setCreateStatusText('Publishing hostel gallery...');
        await apiFetch(`/api/platform/directory-hostels/${propId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            ...(uploadedPhotos.length > 0 ? { photos: uploadedPhotos } : {}),
            ...(uploadedVideos.length > 0 ? { videos: uploadedVideos } : {}),
            isPublic: form.isPublic,
          }),
        });
      }

      showToast('Directory hostel created! Owners can now claim & configure it anytime.');
      setCreateOpen(false);
      resetCreateForm();
      await loadData();
    } catch (err) {
      const parsed = parseDuplicateConflict(err);
      if (parsed) {
        createKeyRef.current = null;
        setCreateConflict(parsed);
      } else {
        showToast(err instanceof Error ? err.message : 'Failed to create hostel', 'error');
        await loadData();
      }
    } finally {
      createInFlightRef.current = false;
      setCreating(false);
      setCreateStatusText(null);
    }
  };

  const openEditModal = (row: DirectoryHostelRow) => {
    const rents = (row.roomPricingSummary || []).map((r) => r.monthlyRent).filter((n) => n > 0);
    const minRent = rents.length ? Math.min(...rents) : 0;
    const maxRent = rents.length > 1 ? Math.max(...rents) : 0;
    const realPhotos = (row.photos || []).filter((u) => u && u !== DEFAULT_DIRECTORY_FALLBACK_PHOTO);
    const currentVideos = row.videos || [];
    setEditingHostel(row);
    setEditInitialMediaUrls([...realPhotos, ...currentVideos]);
    setEditForm({
      name: row.name,
      locality: row.locality,
      city: row.city,
      pincode: extractPincode(row.address || ''),
      address: row.address || '',
      latitude: row.latitude != null ? String(row.latitude) : '',
      longitude: row.longitude != null ? String(row.longitude) : '',
      genderType: row.genderType,
      landmarksText: (row.nearbyLandmarks || []).join(', '),
      indicativeRentMin: minRent > 0 ? String(minRent) : '',
      indicativeRentMax: maxRent > 0 ? String(maxRent) : '',
      description: row.description || '',
      photos: realPhotos,
      videos: currentVideos,
      isPublic: row.isPublic,
    });
  };

  const closeEditModal = () => {
    if (savingEdit || !editingHostel) return;
    const uncommittedIds = getUncommittedUploadedFileIds(
      [...editForm.photos, ...editForm.videos],
      editInitialMediaUrls
    );
    const deleteUrlBase = `/api/platform/directory-hostels/${editingHostel.id}/media`;
    for (const fileId of uncommittedIds) {
      void deleteUploadedFile(fileId, { keepalive: true, deleteUrlBase }).catch(() => {});
    }
    setEditingHostel(null);
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingHostel || savingEdit) return;
    setSavingEdit(true);
    try {
      const landmarks = editForm.landmarksText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 12);
      const minRent = Number(editForm.indicativeRentMin || 0);
      const maxRent = Number(editForm.indicativeRentMax || 0);

      await apiFetch(`/api/platform/directory-hostels/${editingHostel.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editForm.name.trim(),
          locality: editForm.locality.trim(),
          city: editForm.city.trim(),
          address: appendPincodeIfMissing(editForm.address, editForm.pincode),
          latitude: editForm.latitude.trim() ? Number(editForm.latitude) : null,
          longitude: editForm.longitude.trim() ? Number(editForm.longitude) : null,
          genderType: editForm.genderType,
          nearbyLandmarks: landmarks,
          indicativeRentMin: Number.isFinite(minRent) ? Math.max(0, Math.round(minRent)) : 0,
          indicativeRentMax: Number.isFinite(maxRent) ? Math.max(0, Math.round(maxRent)) : 0,
          description: editForm.description.trim(),
          photos: editForm.photos,
          videos: editForm.videos,
          isPublic: editForm.isPublic,
        }),
      });

      const removedIds = getReplacedPersistedFileIds(editInitialMediaUrls, [
        ...editForm.photos,
        ...editForm.videos,
      ]);
      const deleteUrlBase = `/api/platform/directory-hostels/${editingHostel.id}/media`;
      for (const fileId of removedIds) {
        void deleteUploadedFile(fileId, { deleteUrlBase }).catch(() => {});
      }

      showToast(`Saved updates and gallery for "${editForm.name.trim()}".`);
      setEditingHostel(null);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to update hostel', 'error');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleToggleVisibility = async (row: DirectoryHostelRow) => {
    if (toggleInFlightRef.current === row.id || togglingId === row.id) return;
    toggleInFlightRef.current = row.id;
    setTogglingId(row.id);
    try {
      await apiFetch(`/api/platform/directory-hostels/${row.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isPublic: !row.isPublic }),
      });
      showToast(
        !row.isPublic
          ? `"${row.name}" is now visible in public hostel search.`
          : `"${row.name}" is now hidden from public search.`
      );
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not toggle visibility', 'error');
    } finally {
      toggleInFlightRef.current = null;
      setTogglingId(null);
    }
  };

  const confirmDeleteUnclaimed = async () => {
    if (!deleteTarget || deletingHostel) return;
    setDeletingHostel(true);
    try {
      await apiFetch(`/api/platform/directory-hostels/${deleteTarget.id}`, { method: 'DELETE' });
      showToast(`Removed "${deleteTarget.name}" from directory.`);
      setDeleteTarget(null);
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not delete hostel', 'error');
    } finally {
      setDeletingHostel(false);
    }
  };

  const openActivationModal = (opts: {
    propertyId: number;
    hostelName: string;
    locality: string;
    city: string;
    claimId?: number;
    ownerName?: string;
    ownerEmail?: string;
    ownerPhone?: string;
    accountTier?: 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE';
  }) => {
    setGeneratedLink(null);
    setActivationTarget({
      propertyId: opts.propertyId,
      hostelName: opts.hostelName,
      locality: opts.locality,
      city: opts.city,
      claimId: opts.claimId,
    });
    setActivationForm({
      ownerName: opts.ownerName ?? '',
      ownerEmail: opts.ownerEmail ?? '',
      ownerPhone: opts.ownerPhone ?? '',
      accountTier: opts.accountTier ?? 'LISTING_ONLY',
    });
  };

  const handleSendActivation = async (e: FormEvent) => {
    e.preventDefault();
    if (!activationTarget || sendingActivation) return;
    setSendingActivation(true);
    try {
      const res = await apiFetch<{ message: string; invitationUrl?: string }>(
        `/api/platform/directory-hostels/${activationTarget.propertyId}/send-activation`,
        {
          method: 'POST',
          body: JSON.stringify(activationForm),
        }
      );
      showToast(res.message || 'Activation email link sent to hostel owner.');
      if (res.invitationUrl) {
        setGeneratedLink(res.invitationUrl);
      } else {
        setActivationTarget(null);
      }
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not send activation link', 'error');
    } finally {
      setSendingActivation(false);
    }
  };

  const handleRejectClaim = async (claimId: number) => {
    if (rejectClaimInFlightRef.current === claimId || rejectingClaimId === claimId) return;
    rejectClaimInFlightRef.current = claimId;
    setRejectingClaimId(claimId);
    try {
      await apiFetch(`/api/platform/directory-hostels/claims/${claimId}/reject`, {
        method: 'POST',
      });
      showToast('Claim request rejected.');
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to reject request', 'error');
    } finally {
      rejectClaimInFlightRef.current = null;
      setRejectingClaimId(null);
    }
  };

  const pendingClaimsCount = claims.filter((c) => c.status === 'PENDING').length;
  const searchTokens = search
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const filteredHostels = hostels.filter((h) => {
    if (searchTokens.length === 0) return true;
    const haystack = [
      h.name,
      h.locality,
      h.city,
      h.address,
      h.slug,
      h.genderType,
      h.ownerClaimStatus,
      h.description,
      ...(Array.isArray(h.nearbyLandmarks) ? h.nearbyLandmarks : []),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return searchTokens.every((token) => haystack.includes(token));
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 rounded-2xl border border-amber-500/30 bg-amber-50/70 p-4 dark:border-amber-800/40 dark:bg-amber-950/20 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">
            Area Hostel Directory Manager (No Owner Account Needed Upfront)
          </p>
          <p className="mt-1 text-xs text-amber-800/90 dark:text-amber-300/90">
            Seed local hostels with name, area, and reference info so students never see an empty
            search list. Mobile numbers, Instagram/YouTube links, and exact bed counts stay owner-only
            until you send a handover activation link.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setBulkPreview(null);
              setBulkImportOpen(true);
            }}
            className="pg-btn-secondary inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 px-4 py-2 text-xs"
          >
            <Upload className="h-4 w-4" />
            <span>Bulk CSV Import</span>
          </button>
          <button
            type="button"
            onClick={() => setCreateOpen(true)}
            className="pg-btn-primary inline-flex min-h-[42px] shrink-0 items-center justify-center gap-2 px-4 py-2 text-xs"
          >
            <Plus className="h-4 w-4" />
            <span>Add Area Hostel</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-white/10 dark:bg-[#0B1220]">
          <button
            type="button"
            onClick={() => setActiveTab('hostels')}
            className={`min-h-[38px] rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'hostels'
                ? 'bg-[#065F46] text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            Curated Hostels ({totalHostels || hostels.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('claims')}
            className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'claims'
                ? 'bg-[#065F46] text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            <span>Owner Handover Requests</span>
            {pendingClaimsCount > 0 && (
              <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-white">
                {pendingClaimsCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('reviews')}
            className={`inline-flex min-h-[38px] items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-semibold transition-colors ${
              activeTab === 'reviews'
                ? 'bg-[#065F46] text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            <span>Held Ratings</span>
            {pendingReviews.length > 0 && (
              <span className="rounded-full bg-rose-500 px-2 py-0.5 text-[11px] font-bold text-white">
                {pendingReviews.length}
              </span>
            )}
          </button>
        </div>

        {activeTab === 'hostels' && (
          <div className="relative w-full sm:w-80">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, area, landmark, city..."
              className="pg-input min-h-[40px] w-full py-2 pr-9 pl-9 text-sm"
            />
            {search.length > 0 && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear curated hostel search"
                className="absolute top-1/2 right-1.5 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        )}
      </div>

      {error && (
        <ErrorRetryCard
          title="Could not load directory hostels"
          message={error}
          onRetry={() => void loadData()}
        />
      )}

      {loading ? (
        <PageSkeleton variant="cards" rows={4} label="Loading directory hostels" />
      ) : activeTab === 'hostels' ? (
        filteredHostels.length === 0 ? (
          search.trim() ? (
            <EmptyState
              icon={<Search className="h-5 w-5" />}
              title={searchingHostels ? 'Searching curated hostels...' : 'No matching curated hostels'}
              description={`No curated hostels matched "${search.trim()}". Try fewer keywords or clear search.`}
              action={
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="pg-btn-secondary min-h-[38px] px-4 py-2 text-xs"
                >
                  Clear search
                </button>
              }
            />
          ) : (
            <EmptyState
              icon={<Building2 className="h-5 w-5" />}
              title="No curated area hostels added yet"
              description="Click “Add Area Hostel” to list local hostels so students see real results in that area."
            />
          )
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {filteredHostels.map((h) => {
              const rents = (h.roomPricingSummary || []).map((r) => r.monthlyRent).filter((n) => n > 0);
              const minRent = rents.length ? Math.min(...rents) : 0;
              const coverPhotoRaw = (h.photos || [])[0] || DEFAULT_DIRECTORY_FALLBACK_PHOTO;
              const coverPhotoSrc = resolveDirectoryPreviewUrl(h.id, coverPhotoRaw, h.ownerClaimStatus);
              const realPhotoCount = (h.photos || []).filter(
                (u) => u && u !== DEFAULT_DIRECTORY_FALLBACK_PHOTO
              ).length;
              return (
                <div
                  key={h.id}
                  className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900"
                >
                  <div>
                    <div className="flex items-start gap-3">
                      {realPhotoCount > 0 ? (
                        <img
                          src={coverPhotoSrc}
                          alt={h.name}
                          className="h-14 w-14 shrink-0 rounded-xl border border-slate-200 object-cover dark:border-slate-700"
                        />
                      ) : (
                        <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-100 text-emerald-700 dark:border-slate-700 dark:bg-slate-800 dark:text-emerald-300">
                          <MapPin className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <h3 className="font-display text-base font-bold text-slate-900 dark:text-white">
                              {h.name}
                            </h3>
                            <p className="mt-0.5 flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
                              <MapPin className="h-3.5 w-3.5 shrink-0" />
                              <span>
                                {h.locality}, {h.city} · {h.genderType}
                              </span>
                            </p>
                          </div>
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                              h.ownerClaimStatus === 'CONFIGURED'
                                ? 'bg-emerald-500/15 text-[#065F46] dark:text-emerald-300'
                                : h.ownerClaimStatus === 'CLAIMED'
                                  ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {h.ownerClaimStatus === 'CONFIGURED'
                              ? 'Owner Configured'
                              : h.ownerClaimStatus === 'CLAIMED'
                                ? 'Claimed (Setup Pending)'
                                : 'Unclaimed Reference'}
                          </span>
                        </div>
                      </div>
                    </div>

                    {h.nearbyLandmarks.length > 0 && (
                      <p className="mt-2.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                        Landmarks: {h.nearbyLandmarks.join(' · ')}
                      </p>
                    )}

                    <p className="mt-2 text-xs text-slate-600 dark:text-slate-300">
                      Reference tariff: {minRent > 0 ? `${formatINR(minRent)}+/mo` : 'Not set (Owner to configure)'} ·{' '}
                      <span className="font-medium">
                        {realPhotoCount} {realPhotoCount === 1 ? 'photo' : 'photos'}
                        {(h.videos?.length ?? 0) > 0 ? ` · ${h.videos?.length} video` : ''}
                      </span>
                    </p>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-white/10">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={togglingId === h.id}
                        onClick={() => void handleToggleVisibility(h)}
                        className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold disabled:opacity-60 ${
                          h.isPublic
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-[#065F46] dark:border-emerald-400/30 dark:bg-emerald-500/10 dark:text-emerald-400'
                            : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300'
                        }`}
                      >
                        {h.isPublic ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                        <span>{h.isPublic ? 'Visible ON' : 'Hidden OFF'}</span>
                      </button>

                      <a
                        href={`/pg/${h.slug}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="pg-btn-secondary inline-flex min-h-[40px] items-center px-2.5 py-1 text-xs"
                      >
                        Preview Page ↗
                      </a>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {h.ownerClaimStatus === 'UNCLAIMED' && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditModal(h)}
                            className="pg-btn-secondary inline-flex min-h-[40px] items-center gap-1.5 px-2.5 py-1 text-xs"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            <span>Edit &amp; Photos</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              openActivationModal({
                                propertyId: h.id,
                                hostelName: h.name,
                                locality: h.locality,
                                city: h.city,
                              })
                            }
                            className="pg-btn-primary inline-flex min-h-[40px] items-center gap-1.5 px-3 py-1 text-xs"
                          >
                            <Send className="h-3.5 w-3.5" />
                            <span>Send Activation</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(h)}
                            aria-label={`Remove ${h.name}`}
                            className="inline-flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg border border-rose-200 p-2 text-rose-600 hover:bg-rose-50 dark:border-rose-900/50 dark:text-rose-400 dark:hover:bg-rose-950/40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : activeTab === 'reviews' ? (
        pendingReviews.length === 0 ? (
          <EmptyState
            icon={<ShieldAlert className="h-5 w-5" />}
            title="No suspicious or held ratings right now"
            description="When sudden low-rating spikes trigger anti-spam protection, held ratings appear here for verification."
          />
        ) : (
          <div className="space-y-3">
            {pendingReviews.map((rev) => (
              <div
                key={rev.id}
                className="pg-card-static flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center"
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h4 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                      {rev.propertyName} ({rev.locality}, {rev.city})
                    </h4>
                    <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-700 dark:text-amber-300">
                      {rev.exactOverall.toFixed(1)} / 5
                    </span>
                    {rev.anomalyReason && (
                      <span className="rounded-full bg-rose-500/15 px-2 py-0.5 text-[10px] font-bold text-rose-700 dark:text-rose-300">
                        {rev.anomalyReason}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-300">
                    Rater: <strong>{rev.reviewerName}</strong> · {rev.stayDurationLabel} ·{' '}
                    {formatDateTimeIST(rev.createdAt)}
                  </p>
                  {rev.subRatings && (
                    <div className="flex flex-wrap gap-1.5">
                      {RATING_FEATURES.map((f) => {
                        const val = rev.subRatings?.[f.key];
                        if (typeof val !== 'number') return null;
                        return (
                          <span
                            key={f.key}
                            className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                          >
                            {f.shortLabel}: {val}/5
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={moderatingId === rev.id}
                    onClick={() => void handleModerateReview(rev.id, 'APPROVE')}
                    className="pg-btn-primary inline-flex min-h-[40px] items-center gap-1.5 px-3.5 py-2 text-xs disabled:opacity-60"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Approve &amp; Publish</span>
                  </button>
                  <button
                    type="button"
                    disabled={moderatingId === rev.id}
                    onClick={() => void handleModerateReview(rev.id, 'HIDE')}
                    className="inline-flex min-h-[40px] items-center rounded-xl border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-60 dark:border-rose-900/50 dark:text-rose-300 dark:hover:bg-rose-950/30"
                  >
                    Hide Spam
                  </button>
                </div>
              </div>
            ))}
          </div>
        )
      ) : claims.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <Mail className="mx-auto h-10 w-10 text-slate-400" />
          <p className="mt-3 font-display text-base font-bold text-slate-900 dark:text-white">
            No owner handover requests yet
          </p>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            When an owner clicks “Claim / Request Handover” on their reference page, it appears here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {claims.map((c) => (
            <div
              key={c.id}
              className="pg-card-static flex flex-col justify-between gap-4 p-4 sm:flex-row sm:items-center"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h4 className="font-display text-sm font-bold text-slate-900 dark:text-white">
                    {c.propertyName} ({c.locality}, {c.city})
                  </h4>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      c.status === 'PENDING'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : c.status === 'INVITATION_SENT'
                          ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                          : c.status === 'APPROVED'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                    }`}
                  >
                    {c.status}
                  </span>
                </div>
                <p className="text-xs text-slate-700 dark:text-slate-300">
                  Owner: <strong>{c.claimantName}</strong> · {c.claimantEmail} · {c.claimantPhone}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Requested plan: {c.requestedAccountTier} · Submitted {formatDateTimeIST(c.createdAt)}
                </p>
                {c.verificationNote && (
                  <p className="mt-1 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    Note: {c.verificationNote}
                  </p>
                )}
              </div>

              <div className="flex shrink-0 flex-wrap items-center gap-2">
                {c.status === 'PENDING' && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        openActivationModal({
                          propertyId: c.propertyId,
                          hostelName: c.propertyName,
                          locality: c.locality,
                          city: c.city,
                          claimId: c.id,
                          ownerName: c.claimantName,
                          ownerEmail: c.claimantEmail,
                          ownerPhone: c.claimantPhone,
                          accountTier: c.requestedAccountTier,
                        })
                      }
                      className="pg-btn-primary inline-flex min-h-[40px] items-center gap-1.5 px-3.5 py-2 text-xs"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Approve &amp; Send Activation</span>
                    </button>
                    <button
                      type="button"
                      disabled={rejectingClaimId === c.id}
                      onClick={() => void handleRejectClaim(c.id)}
                      className="inline-flex min-h-[40px] items-center rounded-xl border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-60 dark:border-rose-900/50 dark:text-rose-300 dark:hover:bg-rose-950/30"
                    >
                      Reject
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Add Area Hostel Modal */}
      <AccessibleModal
        open={createOpen}
        busy={creating}
        onClose={() => !creating && setCreateOpen(false)}
        ariaLabel="Add Area Directory Hostel"
      >
        <div className="pg-modal-panel max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-[#0B1220]">
          <div className="mb-4">
            <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Add Area Directory Hostel
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Add basic public info only. Mobile number, Instagram, YouTube, and exact beds remain locked for the real owner.
            </p>
          </div>
          <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Hostel Name *
              </label>
              <input
                required
                className={inputClass}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. Sri Sai Vignan Boys Hostel"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Area / Village / Locality *
              </label>
              <input
                required
                className={inputClass}
                value={form.locality}
                onChange={(e) => setForm({ ...form, locality: e.target.value })}
                placeholder="e.g. Vadlamudi"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                City / District *
              </label>
              <input
                required
                className={inputClass}
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
                placeholder="e.g. Guntur"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Pincode (6 digits, optional)
              </label>
              <input
                className={`${inputClass} font-mono`}
                maxLength={6}
                inputMode="numeric"
                value={form.pincode}
                onChange={(e) =>
                  setForm({ ...form, pincode: e.target.value.replace(/\D/g, '').slice(0, 6) })
                }
                placeholder="e.g. 522213"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Category *
              </label>
              <Select
                value={form.genderType}
                onChange={(e) =>
                  setForm({ ...form, genderType: e.target.value as 'BOYS' | 'GIRLS' | 'COED' })
                }
                className={inputClass}
              >
                <option value="BOYS">Boys Hostel</option>
                <option value="GIRLS">Girls Hostel</option>
                <option value="COED">Co-Ed Hostel</option>
              </Select>
            </div>

            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Nearby College / Landmarks
              </label>
              <input
                className={inputClass}
                value={form.landmarksText}
                onChange={(e) => setForm({ ...form, landmarksText: e.target.value })}
                placeholder="e.g. Vignan University Gate, Vadlamudi"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Block / Street Address &amp; Plus Code (optional)
              </label>
              <input
                className={inputClass}
                value={form.address}
                onChange={(e) => {
                  const val = e.target.value;
                  const detectedPin = extractPincode(val);
                  const extracted = extractCoordinatesFromMapUrl(val, {
                    address: val,
                    locality: form.locality,
                    city: form.city,
                  });
                  setForm((prev) => ({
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
                placeholder="e.g. 6HP2+55M, Vignan University Main Rd, Vadlamudi"
              />
            </div>

            <ExactLocationPinField
              address={form.address}
              locality={form.locality}
              city={form.city}
              pincode={form.pincode}
              landmarks={form.landmarksText}
              latitude={form.latitude}
              longitude={form.longitude}
              geocodeEndpoint="/api/platform/directory-hostels/geocode"
              onChangeCoordinates={(latitude, longitude) =>
                setForm((prev) => ({ ...prev, latitude, longitude }))
              }
              onNotify={showToast}
            />

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Indicative Min Rent (₹/mo, optional)
              </label>
              <input
                type="number"
                min={0}
                className={inputClass}
                value={form.indicativeRentMin}
                onChange={(e) => setForm({ ...form, indicativeRentMin: e.target.value })}
                placeholder="e.g. 6000"
              />
            </div>

            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Indicative Max Rent (₹/mo, optional)
              </label>
              <input
                type="number"
                min={0}
                className={inputClass}
                value={form.indicativeRentMax}
                onChange={(e) => setForm({ ...form, indicativeRentMax: e.target.value })}
                placeholder="e.g. 8500"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Short Reference Description (optional)
              </label>
              <textarea
                rows={2}
                className={inputClass}
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                placeholder="Reference location listing — ask the owner to configure verified details."
              />
            </div>

            {/* Hostel Photos & Walkthrough Video Queue (Uploaded directly into hostel's org on create) */}
            <div className="sm:col-span-2 space-y-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 dark:border-slate-800 dark:bg-slate-950/60">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Hostel Photos ({pendingCreatePhotos.length}/6)
                  </span>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {FILE_CATEGORY_POLICIES.PROPERTY_IMAGE.helperLabel}. Auto-compressed to KB and transferred automatically on handover.
                  </p>
                </div>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-600/40 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-[#065F46] hover:bg-emerald-100 dark:border-emerald-700/60 dark:bg-emerald-950/60 dark:text-emerald-300">
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span>Add Photos</span>
                  <input
                    type="file"
                    multiple
                    disabled={creating || pendingCreatePhotos.length >= 6}
                    accept={FILE_CATEGORY_POLICIES.PROPERTY_IMAGE.accept}
                    onChange={(e) => {
                      handleSelectCreatePhotos(e.target.files);
                      e.target.value = '';
                    }}
                    className="sr-only"
                  />
                </label>
              </div>

              {pendingCreatePhotos.length > 0 && (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                  {pendingCreatePhotos.map((item, idx) => (
                    <div
                      key={`${item.file.name}-${idx}`}
                      className="relative aspect-square overflow-hidden rounded-lg border border-slate-200 bg-slate-900 dark:border-slate-700"
                    >
                      {item.previewUrl ? (
                        <img src={item.previewUrl} alt={item.file.name} className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full items-center justify-center text-[10px] text-white">
                          {item.file.name}
                        </div>
                      )}
                      {idx === 0 && (
                        <span className="absolute left-1 top-1 inline-flex items-center gap-0.5 rounded bg-emerald-600 px-1.5 py-0.5 text-[9px] font-bold text-white">
                          <Star className="h-2.5 w-2.5 fill-current" /> Cover
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label={`Remove selected photo ${idx + 1}`}
                        onClick={() => {
                          if (item.previewUrl && typeof URL !== 'undefined') URL.revokeObjectURL(item.previewUrl);
                          setPendingCreatePhotos((prev) => prev.filter((_, i) => i !== idx));
                        }}
                        className="absolute bottom-1 right-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-rose-600 text-white"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="border-t border-slate-200/80 pt-2.5 dark:border-slate-800">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                    <Film className="h-3.5 w-3.5 text-[#10B981]" />
                    Walkthrough Video ({pendingCreateVideos.length + createExternalVideos.length}/2)
                  </span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-600/40 bg-cyan-50 px-2.5 py-1 text-[11px] font-semibold text-cyan-800 hover:bg-cyan-100 dark:border-cyan-700/60 dark:bg-cyan-950/50 dark:text-cyan-300">
                    <Plus className="h-3 w-3" />
                    <span>Attach Video File</span>
                    <input
                      type="file"
                      disabled={creating || pendingCreateVideos.length + createExternalVideos.length >= 2}
                      accept={FILE_CATEGORY_POLICIES.PROPERTY_VIDEO.accept}
                      onChange={(e) => {
                        handleSelectCreateVideo(e.target.files);
                        e.target.value = '';
                      }}
                      className="sr-only"
                    />
                  </label>
                </div>
                <div className="mt-2 flex gap-2">
                  <input
                    type="url"
                    value={createExternalVideoDraft}
                    onChange={(e) => setCreateExternalVideoDraft(e.target.value)}
                    placeholder="Or paste YouTube / Shorts / Reel / Drive URL"
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
                  />
                  <button
                    type="button"
                    onClick={handleAddCreateExternalVideo}
                    disabled={
                      !createExternalVideoDraft.trim() ||
                      pendingCreateVideos.length + createExternalVideos.length >= 2
                    }
                    className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    Add
                  </button>
                </div>
                {(pendingCreateVideos.length > 0 || createExternalVideos.length > 0) && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {pendingCreateVideos.map((f, idx) => (
                      <span
                        key={`${f.name}-${idx}`}
                        className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2.5 py-0.5 text-[11px] font-medium text-slate-800 dark:bg-slate-800 dark:text-slate-200"
                      >
                        {f.name}
                        <button
                          type="button"
                          onClick={() =>
                            setPendingCreateVideos((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </span>
                    ))}
                    {createExternalVideos.map((url, idx) => (
                      <span
                        key={`${url}-${idx}`}
                        className="inline-flex max-w-[220px] items-center gap-1 truncate rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-medium text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200"
                      >
                        <span className="truncate">{url}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setCreateExternalVideos((prev) => prev.filter((_, i) => i !== idx))
                          }
                        >
                          <X className="h-3 w-3 shrink-0" />
                        </button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
            <input
              type="checkbox"
              checked={form.isPublic}
              onChange={(e) => setForm({ ...form, isPublic: e.target.checked })}
              className="h-4 w-4 accent-emerald-600"
            />
            <span>Make visible in public hostel directory right away</span>
          </label>

          <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
            <ShieldAlert className="mr-1 inline h-3.5 w-3.5 text-amber-600" />
            Owner phone, Instagram, Facebook, YouTube, and exact room/bed counts are disabled here so
            only the hostel owner configures them after claiming.
          </div>

          {createConflict && (
            <DuplicateConflictBanner
              conflict={createConflict}
              onDismiss={() => setCreateConflict(null)}
              onCancel={() => {
                setCreateOpen(false);
                resetCreateForm();
              }}
            />
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={creating}
              onClick={() => {
                setCreateOpen(false);
                resetCreateForm();
              }}
              className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
            >
              {creating ? createStatusText || 'Creating...' : 'Create Directory Listing'}
            </button>
          </div>
        </form>
        </div>
      </AccessibleModal>

      {/* Edit Unclaimed Directory Hostel & Media Modal */}
      <AccessibleModal
        open={editingHostel !== null}
        busy={savingEdit}
        onClose={closeEditModal}
        ariaLabel="Edit Directory Hostel and Media"
      >
        {editingHostel && (
          <div className="pg-modal-panel max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-[#0B1220]">
            <div className="mb-4">
              <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                Edit Directory Hostel &amp; Gallery
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Upload photos/videos directly to this hostel’s organization. When you send an activation link and the owner claims it, all uploaded media automatically stays with their account and admin editing locks.
              </p>
            </div>
            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Hostel Name *
                  </label>
                  <input
                    required
                    className={inputClass}
                    value={editForm.name}
                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Area / Locality *
                  </label>
                  <input
                    required
                    className={inputClass}
                    value={editForm.locality}
                    onChange={(e) => setEditForm({ ...editForm, locality: e.target.value })}
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    City / District *
                  </label>
                  <input
                    required
                    className={inputClass}
                    value={editForm.city}
                    onChange={(e) => setEditForm({ ...editForm, city: e.target.value })}
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Category *
                  </label>
                  <Select
                    value={editForm.genderType}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        genderType: e.target.value as 'BOYS' | 'GIRLS' | 'COED',
                      })
                    }
                    className={inputClass}
                  >
                    <option value="BOYS">Boys Hostel</option>
                    <option value="GIRLS">Girls Hostel</option>
                    <option value="COED">Co-Ed Hostel</option>
                  </Select>
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Pincode (6 digits)
                  </label>
                  <input
                    className={`${inputClass} font-mono`}
                    maxLength={6}
                    inputMode="numeric"
                    value={editForm.pincode}
                    onChange={(e) =>
                      setEditForm({
                        ...editForm,
                        pincode: e.target.value.replace(/\D/g, '').slice(0, 6),
                      })
                    }
                    placeholder="522213"
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Nearby Landmarks
                  </label>
                  <input
                    className={inputClass}
                    value={editForm.landmarksText}
                    onChange={(e) => setEditForm({ ...editForm, landmarksText: e.target.value })}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Block / Street Address &amp; Plus Code
                  </label>
                  <input
                    className={inputClass}
                    value={editForm.address}
                    onChange={(e) => {
                      const val = e.target.value;
                      const detectedPin = extractPincode(val);
                      const extracted = extractCoordinatesFromMapUrl(val, {
                        address: val,
                        locality: editForm.locality,
                        city: editForm.city,
                      });
                      setEditForm((prev) => ({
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
                    placeholder="e.g. 6HP2+55M, Vignan University Main Rd, Vadlamudi"
                  />
                </div>
                <ExactLocationPinField
                  address={editForm.address}
                  locality={editForm.locality}
                  city={editForm.city}
                  pincode={editForm.pincode}
                  landmarks={editForm.landmarksText}
                  latitude={editForm.latitude}
                  longitude={editForm.longitude}
                  geocodeEndpoint="/api/platform/directory-hostels/geocode"
                  onChangeCoordinates={(latitude, longitude) =>
                    setEditForm((prev) => ({ ...prev, latitude, longitude }))
                  }
                  onNotify={showToast}
                />
                <div>
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Indicative Min Rent (₹/mo)
                  </label>
                  <input
                    type="number"
                    min={0}
                    className={inputClass}
                    value={editForm.indicativeRentMin}
                    onChange={(e) =>
                      setEditForm({ ...editForm, indicativeRentMin: e.target.value })
                    }
                  />
                </div>
                <div>
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Indicative Max Rent (₹/mo)
                  </label>
                  <input
                    type="number"
                    min={0}
                    className={inputClass}
                    value={editForm.indicativeRentMax}
                    onChange={(e) =>
                      setEditForm({ ...editForm, indicativeRentMax: e.target.value })
                    }
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                    Short Reference Description
                  </label>
                  <textarea
                    rows={2}
                    className={inputClass}
                    value={editForm.description}
                    onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                  />
                </div>

                <HostelMediaEditor
                  photos={editForm.photos}
                  videos={editForm.videos}
                  onPhotosChange={(nextPhotos) =>
                    setEditForm((prev) => ({ ...prev, photos: nextPhotos }))
                  }
                  onVideosChange={(nextVideos) =>
                    setEditForm((prev) => ({ ...prev, videos: nextVideos }))
                  }
                  onNotify={showToast}
                  isPublicListing={editForm.isPublic}
                  uploadEndpoints={{
                    presignUrl: `/api/platform/directory-hostels/${editingHostel.id}/media/presign`,
                    confirmUrl: `/api/platform/directory-hostels/${editingHostel.id}/media/confirm`,
                    uploadUrl: `/api/platform/directory-hostels/${editingHostel.id}/media/upload`,
                    deleteUrlBase: `/api/platform/directory-hostels/${editingHostel.id}/media`,
                  }}
                  previewUrlResolver={(url) =>
                    resolveDirectoryPreviewUrl(editingHostel.id, url, editingHostel.ownerClaimStatus)
                  }
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={editForm.isPublic}
                  onChange={(e) => setEditForm({ ...editForm, isPublic: e.target.checked })}
                  className="h-4 w-4 accent-emerald-600"
                />
                <span>Visible in public hostel directory (uncheck to keep images private to Admin)</span>
              </label>

              {createConflict && (
            <DuplicateConflictBanner
              conflict={createConflict}
              onDismiss={() => setCreateConflict(null)}
              onCancel={() => {
                setCreateOpen(false);
                resetCreateForm();
              }}
            />
          )}

          <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={savingEdit}
                  onClick={closeEditModal}
                  className="pg-btn-secondary min-h-10 px-4 py-2 text-xs"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-60"
                >
                  {savingEdit ? 'Saving...' : 'Save Changes & Gallery'}
                </button>
              </div>
            </form>
          </div>
        )}
      </AccessibleModal>

      {/* Send Handover / Activation Email Link Modal */}
      <AccessibleModal
        open={activationTarget !== null}
        busy={sendingActivation}
        onClose={() => !sendingActivation && setActivationTarget(null)}
        ariaLabel="Send Hostel Activation Link"
      >
        <div className="pg-modal-panel max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-[#0B1220]">
          <div className="mb-4">
            <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
              Send Hostel Activation Link
            </h3>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              {activationTarget
                ? `Email the activation link to hand over "${activationTarget.hostelName}" (${activationTarget.locality}, ${activationTarget.city}).`
                : ''}
            </p>
          </div>
          <form onSubmit={handleSendActivation} className="space-y-4">
          <div>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Owner Name *
            </label>
            <input
              required
              className={inputClass}
              value={activationForm.ownerName}
              onChange={(e) => setActivationForm({ ...activationForm, ownerName: e.target.value })}
              placeholder="e.g. Ramesh Chowdary"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Owner Email (Activation Link Destination) *
            </label>
            <input
              type="email"
              required
              className={inputClass}
              value={activationForm.ownerEmail}
              onChange={(e) => setActivationForm({ ...activationForm, ownerEmail: e.target.value })}
              placeholder="owner@hostel.com"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Owner Mobile (optional — owner can customize later)
            </label>
            <input
              type="tel"
              className={inputClass}
              value={activationForm.ownerPhone}
              onChange={(e) => setActivationForm({ ...activationForm, ownerPhone: e.target.value })}
              placeholder="10-digit mobile"
            />
          </div>

          <div>
            <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Initial Account Mode *
            </label>
            <Select
              value={activationForm.accountTier}
              onChange={(e) =>
                setActivationForm({
                  ...activationForm,
                  accountTier: e.target.value as 'LISTING_ONLY' | 'LISTING_AND_SOFTWARE',
                })
              }
              className={inputClass}
            >
              <option value="LISTING_ONLY">Free Public Listing (Contacts, Socials &amp; 0–9 / 10+ Beds)</option>
              <option value="LISTING_AND_SOFTWARE">Listing + Full Software (30-Day Trial)</option>
            </Select>
          </div>

          {generatedLink && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-50 p-3 text-xs dark:bg-emerald-950/30">
              <p className="font-semibold text-[#065F46] dark:text-emerald-300">
                Activation Link Ready (Copy / Share):
              </p>
              <div className="mt-1.5 flex items-center gap-2">
                <input
                  readOnly
                  value={generatedLink}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-900"
                />
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(generatedLink);
                    showToast('Activation link copied!');
                  }}
                  className="shrink-0 rounded-lg bg-[#065F46] px-2.5 py-1.5 font-semibold text-white"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {createConflict && (
            <DuplicateConflictBanner
              conflict={createConflict}
              onDismiss={() => setCreateConflict(null)}
              onCancel={() => {
                setCreateOpen(false);
                resetCreateForm();
              }}
            />
          )}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={sendingActivation}
              onClick={() => setActivationTarget(null)}
              className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-300"
            >
              Close
            </button>
            <button
              type="submit"
              disabled={sendingActivation}
              className="rounded-xl bg-[#065F46] px-4 py-2 text-xs font-semibold text-white hover:bg-[#064E3B] disabled:opacity-60"
            >
              {sendingActivation ? 'Sending...' : 'Issue Activation Link'}
            </button>
          </div>
        </form>
        </div>
      </AccessibleModal>

      {/* Bulk CSV / Scraper-Kit Import Modal */}
      <AccessibleModal
        open={bulkImportOpen}
        onClose={() => !bulkBusy && setBulkImportOpen(false)}
        ariaLabel="Bulk Import Area Hostels from CSV"
      >
        <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-xl dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                Bulk CSV Hostel Import (Lean Location-Only Mode)
              </h3>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Upload a CSV exported from google-maps-scraper-kit or spreadsheet. Non-hostel entries (Hotels/OYO/Lodges), closed places, and duplicates are automatically stripped — saving zero fake photos.
              </p>
            </div>
            <button
              type="button"
              onClick={() => !bulkBusy && setBulkImportOpen(false)}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
              aria-label="Close bulk import modal"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-3">
            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Fallback City (Optional)</label>
              <input
                className={inputClass}
                value={bulkDefaultCity}
                onChange={(e) => setBulkDefaultCity(e.target.value)}
                placeholder="Auto-detected from CSV / GPS"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Fallback Locality (Optional)</label>
              <input
                className={inputClass}
                value={bulkDefaultLocality}
                onChange={(e) => setBulkDefaultLocality(e.target.value)}
                placeholder="Auto-detected from CSV / GPS"
              />
            </div>
            <div>
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">Extra College Tag (Optional)</label>
              <input
                className={inputClass}
                value={bulkDefaultLandmark}
                onChange={(e) => setBulkDefaultLandmark(e.target.value)}
                placeholder="Auto-tagged when matched"
              />
            </div>
          </div>

          <div className="mt-3">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                CSV Content (supports multi-file upload; auto-detects AP/TS city, area &amp; colleges)
              </label>
              <label className="cursor-pointer rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200">
                Choose .csv File(s)
                <input
                  type="file"
                  accept=".csv,text/csv"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length === 0) return;
                    void Promise.all(files.map((f) => f.text())).then((texts) => {
                      const cleaned = texts
                        .map((t) => t.replace(/^\uFEFF/, '').trim())
                        .filter(Boolean);
                      if (cleaned.length === 0) return;
                      const firstLines = cleaned[0].split(/\r?\n/);
                      const header = firstLines[0] || '';
                      const bodyRows = cleaned.flatMap((block, idx) => {
                        const lines = block.split(/\r?\n/).filter((l) => l.trim().length > 0);
                        return idx === 0 ? lines : lines.slice(1);
                      });
                      setBulkCsvText([header, ...bodyRows.slice(1)].join('\n'));
                      setBulkPreview(null);
                    });
                  }}
                />
              </label>
            </div>
            <textarea
              rows={7}
              value={bulkCsvText}
              onChange={(e) => {
                setBulkCsvText(e.target.value);
                setBulkPreview(null);
              }}
              placeholder={'name,address,city,locality,latitude,longitude,category\nSri Venkateswara Boys Hostel,"Opp Vignan Gate, Vadlamudi",Guntur,Vadlamudi,16.2335,80.5509,Boys Hostel'}
              className={`${inputClass} mt-1.5 font-mono text-[11px]`}
            />
          </div>

          {bulkPreview && (
            <div className="mt-4 rounded-xl border border-emerald-500/30 bg-emerald-50/70 p-3.5 text-xs dark:border-emerald-800/50 dark:bg-emerald-950/30">
              <div className="flex flex-wrap gap-3 font-semibold text-slate-800 dark:text-slate-100">
                <span className="text-emerald-700 dark:text-emerald-300">Ready to Import: {bulkPreview.stats.acceptedCount}</span>
                <span className="text-amber-700 dark:text-amber-300">Junk Filtered: {bulkPreview.stats.junkFilteredCount + bulkPreview.stats.closedFilteredCount}</span>
                <span className="text-slate-600 dark:text-slate-300">
                  Duplicates Skipped: {bulkPreview.stats.duplicateInBatchCount + bulkPreview.stats.duplicateInDbCount}
                </span>
              </div>
              {bulkPreview.accepted.length > 0 && (
                <ul className="mt-2 max-h-28 space-y-1 overflow-y-auto text-[11px] text-slate-700 dark:text-slate-300">
                  {bulkPreview.accepted.slice(0, 12).map((row, idx) => (
                    <li key={idx}>
                      • {row.name} ({row.genderType}) — {row.locality}, {row.city}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={bulkBusy || !bulkCsvText.trim()}
              onClick={() => void handleBulkPreviewOrImport(true)}
              className="pg-btn-secondary min-h-10 px-4 py-2 text-xs disabled:opacity-50"
            >
              {bulkBusy ? 'Checking...' : 'Preview Clean Filter'}
            </button>
            <button
              type="button"
              disabled={bulkBusy || !bulkCsvText.trim()}
              onClick={() => void handleBulkPreviewOrImport(false)}
              className="pg-btn-primary min-h-10 px-4 py-2 text-xs disabled:opacity-50"
            >
              {bulkBusy ? 'Importing...' : 'Import Clean Location Hostels'}
            </button>
          </div>
        </div>
      </AccessibleModal>

      <ConfirmDialog
        open={deleteTarget !== null}
        title="Remove Unclaimed Reference Hostel"
        description={
          deleteTarget
            ? `Remove unclaimed reference hostel "${deleteTarget.name}" (${deleteTarget.locality}, ${deleteTarget.city})?`
            : ''
        }
        confirmLabel="Remove Hostel"
        destructive
        loading={deletingHostel}
        onConfirm={() => void confirmDeleteUnclaimed()}
        onCancel={() => {
          if (!deletingHostel) setDeleteTarget(null);
        }}
      />
    </div>
  );
}
