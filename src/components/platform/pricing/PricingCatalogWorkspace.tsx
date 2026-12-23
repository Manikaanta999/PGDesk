import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getPricingVersion, listPricingVersions } from '../../../lib/pricingApi';
import { getSafeRetirementGuidance } from '../../../lib/pricingUi';
import type {
  PricingOffer,
  PricingPreviewDraftPayload,
  PricingVersionDetails,
  PricingVersionHistoryItem,
  PricingVersionStatus,
} from '../../../lib/types/pricing';
import { PricingDraftEditorPanel } from './PricingDraftEditorPanel';
import { PricingPreviewPanel } from './PricingPreviewPanel';
import { PricingPublicationFlowModal } from './PricingPublicationFlowModal';
import { PricingRetirementModal } from './PricingRetirementModal';
import { PricingVersionDetailView } from './PricingVersionDetailView';
import { PricingVersionHistoryPanel } from './PricingVersionHistoryPanel';
import { PlatformListingSettingsCard } from './PlatformListingSettingsCard';

type PricingWorkspaceMode = 'list' | 'detail' | 'create' | 'edit' | 'preview';

interface PricingCatalogWorkspaceProps {
  routeVersionId?: string | null;
  resetKey?: number;
  onDirtyChange?: (dirty: boolean) => void;
}

export function PricingCatalogWorkspace({
  routeVersionId = null,
  resetKey = 0,
  onDirtyChange,
}: PricingCatalogWorkspaceProps) {
  const navigate = useNavigate();

  // History list state
  const [versions, setVersions] = useState<PricingVersionHistoryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [offerFilter, setOfferFilter] = useState<'ALL' | PricingOffer>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | PricingVersionStatus>('ALL');
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Active subview & detail state
  const [mode, setMode] = useState<PricingWorkspaceMode>(routeVersionId ? 'detail' : 'list');
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(routeVersionId);
  const [selectedVersion, setSelectedVersion] = useState<PricingVersionDetails | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [editSessionKey, setEditSessionKey] = useState(0);

  // Unsaved draft preview overlay inside editor
  const [draftPreview, setDraftPreview] = useState<PricingPreviewDraftPayload | null>(null);

  // Step-up OTP modals
  const [publishModalOpen, setPublishModalOpen] = useState(false);
  const [retireModalOpen, setRetireModalOpen] = useState(false);

  const detailRequestSeqRef = useRef(0);
  const prevRouteVersionIdRef = useRef<string | null>(null);
  const prevResetKeyRef = useRef<number>(resetKey);
  const selectedVersionRef = useRef<PricingVersionDetails | null>(null);
  selectedVersionRef.current = selectedVersion;

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const response = await listPricingVersions({
        ...(offerFilter !== 'ALL' ? { offer: offerFilter } : {}),
        ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
        page,
        pageSize,
      });
      setVersions(response.versions);
      setTotal(response.total);
    } catch (err) {
      setHistoryError(
        err instanceof Error ? err.message : 'Unable to load pricing version history.'
      );
    } finally {
      setHistoryLoading(false);
    }
  }, [offerFilter, statusFilter, page, pageSize]);

  const loadVersionDetails = useCallback(async (versionId: string): Promise<PricingVersionDetails> => {
    const requestSeq = ++detailRequestSeqRef.current;
    setDetailLoading(true);
    setDetailError(null);
    try {
      const details = await getPricingVersion(versionId);
      if (detailRequestSeqRef.current !== requestSeq) {
        return details;
      }
      setSelectedVersion(details);
      return details;
    } catch (err) {
      if (detailRequestSeqRef.current !== requestSeq) {
        throw err;
      }
      const message =
        err instanceof Error ? err.message : 'Unable to load pricing version details.';
      setDetailError(message);
      throw err;
    } finally {
      if (detailRequestSeqRef.current === requestSeq) {
        setDetailLoading(false);
      }
    }
  }, []);

  const reloadDraftVersion = useCallback(async (versionId: string): Promise<PricingVersionDetails> => {
    const requestSeq = ++detailRequestSeqRef.current;
    const details = await getPricingVersion(versionId);
    if (detailRequestSeqRef.current === requestSeq) {
      setSelectedVersion(details);
      setDetailError(null);
    }
    return details;
  }, []);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  useEffect(() => {
    const prevRouteVersionId = prevRouteVersionIdRef.current;
    const prevResetKey = prevResetKeyRef.current;
    prevRouteVersionIdRef.current = routeVersionId;
    prevResetKeyRef.current = resetKey;

    if (routeVersionId) {
      if (routeVersionId !== prevRouteVersionId || resetKey !== prevResetKey) {
        setSelectedVersionId(routeVersionId);
        if (selectedVersionRef.current?.versionId !== routeVersionId) {
          setSelectedVersion(null);
        }
        setDraftPreview(null);
        setPublishModalOpen(false);
        setRetireModalOpen(false);
        onDirtyChange?.(false);
        setMode('detail');
        void loadVersionDetails(routeVersionId).catch(() => {});
      }
      return;
    }

    if (prevRouteVersionId !== null || resetKey !== prevResetKey) {
      detailRequestSeqRef.current += 1;
      setMode('list');
      setSelectedVersionId(null);
      setSelectedVersion(null);
      setDetailLoading(false);
      setDetailError(null);
      setDraftPreview(null);
      setPublishModalOpen(false);
      setRetireModalOpen(false);
      onDirtyChange?.(false);
    }
  }, [routeVersionId, resetKey, loadVersionDetails, onDirtyChange]);

  const handleSelectVersion = (versionId: string) => {
    setSelectedVersionId(versionId);
    setSelectedVersion(null);
    setMode('detail');
    navigate(`/platform-admin/pricing/${encodeURIComponent(versionId)}`);
    void loadVersionDetails(versionId).catch(() => {});
  };

  const handleBackToList = () => {
    detailRequestSeqRef.current += 1;
    setMode('list');
    setSelectedVersionId(null);
    setSelectedVersion(null);
    setDetailLoading(false);
    setDetailError(null);
    setDraftPreview(null);
    onDirtyChange?.(false);
    navigate('/platform-admin/pricing');
  };

  const retirementGuidance = useMemo(() => {
    if (!selectedVersion) return null;
    const hasCompletePublishedList =
      offerFilter === 'ALL' &&
      (statusFilter === 'ALL' || statusFilter === 'PUBLISHED') &&
      total <= versions.length;

    return getSafeRetirementGuidance({
      target: {
        versionId: selectedVersion.versionId,
        offer: selectedVersion.offer,
        effectiveFrom: selectedVersion.effectiveFrom,
        status: selectedVersion.status,
      },
      knownPublishedSameOffer: versions,
      hasCompletePublishedList,
    });
  }, [selectedVersion, versions, total, offerFilter, statusFilter]);

  const handleRefreshAfterMutation = async (updated: PricingVersionDetails) => {
    setSelectedVersionId(updated.versionId);
    setSelectedVersion(updated);
    setDetailError(null);
    await loadHistory();
  };

  return (
    <div className="space-y-6">
      {mode === 'list' && (
        <PricingVersionHistoryPanel
          versions={versions}
          total={total}
          page={page}
          pageSize={pageSize}
          offerFilter={offerFilter}
          statusFilter={statusFilter}
          selectedVersionId={selectedVersionId}
          loading={historyLoading}
          error={historyError}
          onOfferFilterChange={(offer) => {
            setOfferFilter(offer);
            setPage(1);
          }}
          onStatusFilterChange={(status) => {
            setStatusFilter(status);
            setPage(1);
          }}
          onPageChange={setPage}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
          onRetry={() => void loadHistory()}
          onSelectVersion={handleSelectVersion}
          onNewDraft={() => {
            setDraftPreview(null);
            setEditSessionKey((prev) => prev + 1);
            setMode('create');
          }}
        />
      )}

      {mode === 'detail' && (
        <PricingVersionDetailView
          version={selectedVersion}
          loading={detailLoading}
          error={detailError}
          retirementGuidance={retirementGuidance}
          onRetry={() => {
            if (selectedVersionId) void loadVersionDetails(selectedVersionId).catch(() => {});
          }}
          onEditDraft={() => {
            setDraftPreview(null);
            setEditSessionKey((prev) => prev + 1);
            setMode('edit');
          }}
          onOpenPreview={() => setMode('preview')}
          onOpenPublish={() => setPublishModalOpen(true)}
          onOpenRetire={() => setRetireModalOpen(true)}
          onBackToList={handleBackToList}
        />
      )}

      {(mode === 'create' || mode === 'edit') && (
        <>
          <div className={draftPreview ? 'hidden' : ''}>
            <PricingDraftEditorPanel
              mode={mode}
              initialVersion={mode === 'edit' ? selectedVersion ?? undefined : undefined}
              editSessionKey={editSessionKey}
              onSaved={(saved) => {
                void handleRefreshAfterMutation(saved);
                setDraftPreview(null);
                setMode('detail');
                navigate(`/platform-admin/pricing/${encodeURIComponent(saved.versionId)}`);
              }}
              onReloadLatest={reloadDraftVersion}
              onPreviewDraft={(draft) => setDraftPreview(draft)}
              onCancel={() => {
                setDraftPreview(null);
                if (mode === 'edit' && selectedVersion) {
                  setMode('detail');
                } else {
                  handleBackToList();
                }
              }}
              onDirtyChange={onDirtyChange}
            />
          </div>

          {draftPreview && (
            <PricingPreviewPanel
              sourceLabel={draftPreview.versionId || 'Unsaved Draft'}
              draft={draftPreview}
              defaultEffectiveDate={draftPreview.effectiveFrom}
              onBack={() => setDraftPreview(null)}
            />
          )}
        </>
      )}

      {mode === 'preview' && selectedVersion && (
        <PricingPreviewPanel
          sourceLabel={selectedVersion.versionId}
          versionId={selectedVersion.versionId}
          defaultEffectiveDate={selectedVersion.effectiveFrom}
          onBack={() => setMode('detail')}
        />
      )}

      {mode === 'list' && (
        <div className="mb-6">
          <PlatformListingSettingsCard />
        </div>
      )}

      <PricingPublicationFlowModal
        open={publishModalOpen}
        version={selectedVersion}
        onClose={() => setPublishModalOpen(false)}
        onPublished={(published) => {
          void handleRefreshAfterMutation(published);
        }}
        onPreviewBeforePublish={() => {
          setPublishModalOpen(false);
          setMode('preview');
        }}
        onReloadRequired={(versionId) => {
          setPublishModalOpen(false);
          void loadVersionDetails(versionId).catch(() => {});
        }}
      />

      <PricingRetirementModal
        open={retireModalOpen}
        version={selectedVersion}
        guidance={retirementGuidance}
        onClose={() => setRetireModalOpen(false)}
        onRetired={(retired) => {
          void handleRefreshAfterMutation(retired);
        }}
        onReloadLatest={loadVersionDetails}
      />
    </div>
  );
}
