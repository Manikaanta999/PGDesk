import { Select } from '../../ui/Select';
import React from 'react';
import { ChevronLeft, ChevronRight, Eye, Layers, Plus } from 'lucide-react';
import { formatDateIN } from '../../../lib/format';
import type {
  PricingOffer,
  PricingVersionHistoryItem,
  PricingVersionStatus,
} from '../../../lib/types/pricing';
import { EmptyState } from '../../ui/EmptyState';
import { ErrorRetryCard } from '../../ui/ErrorRetryCard';
import { PageSkeleton } from '../../ui/PageSkeleton';
import { PricingOfferBadge, PricingStatusBadge } from './PricingVersionBadges';

interface PricingVersionHistoryPanelProps {
  versions: PricingVersionHistoryItem[];
  total: number;
  page: number;
  pageSize: number;
  offerFilter: 'ALL' | PricingOffer;
  statusFilter: 'ALL' | PricingVersionStatus;
  selectedVersionId: string | null;
  loading: boolean;
  error: string | null;
  onOfferFilterChange: (offer: 'ALL' | PricingOffer) => void;
  onStatusFilterChange: (status: 'ALL' | PricingVersionStatus) => void;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  onRetry: () => void;
  onSelectVersion: (versionId: string) => void;
  onNewDraft: () => void;
}

const selectClass =
  'min-h-[40px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus-visible:border-emerald-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-white';

export function PricingVersionHistoryPanel({
  versions,
  total,
  page,
  pageSize,
  offerFilter,
  statusFilter,
  selectedVersionId,
  loading,
  error,
  onOfferFilterChange,
  onStatusFilterChange,
  onPageChange,
  onPageSizeChange,
  onRetry,
  onSelectVersion,
  onNewDraft,
}: PricingVersionHistoryPanelProps) {
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
  const hasFilters = offerFilter !== 'ALL' || statusFilter !== 'ALL';

  return (
    <section aria-labelledby="pricing-history-heading" className="space-y-4">
      <div className="flex flex-col gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:flex-row sm:items-end sm:justify-between dark:border-slate-800 dark:bg-slate-900">
        <div className="space-y-1">
          <h2
            id="pricing-history-heading"
            className="font-display text-lg font-bold text-slate-900 dark:text-white"
          >
            Pricing Version Catalog
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Review draft, published, and retired pricing versions. Publishing updates catalog
            pricing without auto-assigning existing organizations.
          </p>
        </div>
        <button
          type="button"
          onClick={onNewDraft}
          className="inline-flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-lg bg-[#065F46] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#064E3B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-slate-900"
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          <span>New Draft</span>
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <div className="min-w-[150px] flex-1 sm:flex-initial">
          <label
            htmlFor="pricing-filter-offer"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            Offer
          </label>
          <Select
            id="pricing-filter-offer"
            value={offerFilter}
            onChange={(e) => onOfferFilterChange(e.target.value as 'ALL' | PricingOffer)}
            className={`mt-1 w-full ${selectClass}`}
          >
            <option value="ALL">All Offers</option>
            <option value="LAUNCH">Launch</option>
            <option value="STANDARD">Standard</option>
          </Select>
        </div>

        <div className="min-w-[150px] flex-1 sm:flex-initial">
          <label
            htmlFor="pricing-filter-status"
            className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
          >
            Status
          </label>
          <Select
            id="pricing-filter-status"
            value={statusFilter}
            onChange={(e) => onStatusFilterChange(e.target.value as 'ALL' | PricingVersionStatus)}
            className={`mt-1 w-full ${selectClass}`}
          >
            <option value="ALL">All Statuses</option>
            <option value="DRAFT">Draft</option>
            <option value="PUBLISHED">Published</option>
            <option value="RETIRED">Retired</option>
          </Select>
        </div>

        {onPageSizeChange && (
          <div className="min-w-[130px] flex-1 sm:flex-initial">
            <label
              htmlFor="pricing-filter-pagesize"
              className="block text-xs font-semibold text-slate-700 dark:text-slate-300"
            >
              Rows per page
            </label>
            <Select
              id="pricing-filter-pagesize"
              value={String(pageSize)}
              onChange={(e) => onPageSizeChange(Number(e.target.value))}
              className={`mt-1 w-full ${selectClass}`}
            >
              <option value="10">10</option>
              <option value="25">25</option>
              <option value="50">50</option>
              <option value="100">100</option>
            </Select>
          </div>
        )}

        {hasFilters && (
          <button
            type="button"
            onClick={() => {
              onOfferFilterChange('ALL');
              onStatusFilterChange('ALL');
            }}
            className="min-h-[40px] rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            Clear filters
          </button>
        )}
      </div>

      {loading ? (
        <PageSkeleton variant="list" rows={5} label="Loading pricing version history" />
      ) : error ? (
        <ErrorRetryCard
          title="Unable to load pricing versions"
          message={error}
          onRetry={onRetry}
        />
      ) : versions.length === 0 ? (
        <EmptyState
          icon={<Layers className="h-5 w-5" aria-hidden="true" />}
          title={hasFilters ? 'No matching pricing versions' : 'No pricing versions yet'}
          description={
            hasFilters
              ? 'No pricing versions match the selected offer or status filters.'
              : 'Create a Launch or Standard pricing draft to configure rates and preview calculations.'
          }
          action={
            hasFilters ? (
              <button
                type="button"
                onClick={() => {
                  onOfferFilterChange('ALL');
                  onStatusFilterChange('ALL');
                }}
                className="inline-flex min-h-[44px] items-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                Reset filters
              </button>
            ) : (
              <button
                type="button"
                onClick={onNewDraft}
                className="inline-flex min-h-[44px] items-center gap-2 rounded-lg bg-[#065F46] px-4 py-2 text-sm font-semibold text-white hover:bg-[#064E3B] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600"
              >
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>Create First Draft</span>
              </button>
            )
          }
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          {/* Mobile card layout */}
          <div className="divide-y divide-slate-100 md:hidden dark:divide-slate-800">
            {versions.map((v) => {
              const isSelected = selectedVersionId === v.versionId;
              return (
                <div
                  key={v.versionId}
                  className={`space-y-3 p-4 ${
                    isSelected ? 'bg-emerald-50/50 dark:bg-teal-950/20' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                        {v.versionId}
                      </p>
                      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        Effective: <span className="tabular-nums">{formatDateIN(v.effectiveFrom)}</span>
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <PricingOfferBadge offer={v.offer} />
                      <PricingStatusBadge status={v.status} />
                    </div>
                  </div>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">Created</dt>
                      <dd className="font-medium text-slate-800 tabular-nums dark:text-slate-200">
                        {formatDateIN(v.createdAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">Creator</dt>
                      <dd className="font-medium text-slate-800 dark:text-slate-200">
                        {v.createdBy.name}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">Publisher</dt>
                      <dd className="font-medium text-slate-800 dark:text-slate-200">
                        {v.publishedBy ? v.publishedBy.name : 'Not published'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-slate-500 dark:text-slate-400">Published</dt>
                      <dd className="font-medium text-slate-800 tabular-nums dark:text-slate-200">
                        {v.publishedAt ? formatDateIN(v.publishedAt) : '—'}
                      </dd>
                    </div>
                  </dl>
                  <button
                    type="button"
                    onClick={() => onSelectVersion(v.versionId)}
                    className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Inspect details</span>
                  </button>
                </div>
              );
            })}
          </div>

          {/* Desktop table layout */}
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase tracking-wide text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-400">
                <tr>
                  <th scope="col" className="px-4 py-3">Version ID</th>
                  <th scope="col" className="px-4 py-3">Offer</th>
                  <th scope="col" className="px-4 py-3">Status</th>
                  <th scope="col" className="px-4 py-3">Effective Date</th>
                  <th scope="col" className="px-4 py-3">Created</th>
                  <th scope="col" className="px-4 py-3">Creator</th>
                  <th scope="col" className="px-4 py-3">Publisher</th>
                  <th scope="col" className="px-4 py-3">Published</th>
                  <th scope="col" className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {versions.map((v) => {
                  const isSelected = selectedVersionId === v.versionId;
                  return (
                    <tr
                      key={v.versionId}
                      className={`transition-colors hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                        isSelected ? 'bg-emerald-50/50 dark:bg-teal-950/20' : ''
                      }`}
                    >
                      <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-900 dark:text-white">
                        {v.versionId}
                      </td>
                      <td className="px-4 py-3">
                        <PricingOfferBadge offer={v.offer} />
                      </td>
                      <td className="px-4 py-3">
                        <PricingStatusBadge status={v.status} />
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700 tabular-nums dark:text-slate-300">
                        {formatDateIN(v.effectiveFrom)}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700 tabular-nums dark:text-slate-300">
                        {formatDateIN(v.createdAt)}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
                        {v.createdBy.name}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700 dark:text-slate-300">
                        {v.publishedBy ? v.publishedBy.name : (
                          <span className="text-slate-400 dark:text-slate-400">Not published</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-700 tabular-nums dark:text-slate-300">
                        {v.publishedAt ? formatDateIN(v.publishedAt) : (
                          <span className="text-slate-400 dark:text-slate-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => onSelectVersion(v.versionId)}
                          className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
                        >
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Details</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Server-backed pagination bar */}
          <div className="flex flex-col gap-3 border-t border-slate-200 px-4 py-3 text-xs text-slate-600 sm:flex-row sm:items-center sm:justify-between dark:border-slate-800 dark:text-slate-400">
            <p className="tabular-nums">
              Page <span className="font-semibold text-slate-900 dark:text-white">{page}</span> of{' '}
              <span className="font-semibold text-slate-900 dark:text-white">{totalPages}</span> ·{' '}
              <span className="font-semibold text-slate-900 dark:text-white">{total}</span> total{' '}
              {total === 1 ? 'version' : 'versions'}
            </p>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => onPageChange(page - 1)}
                className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                <span>Previous</span>
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => onPageChange(page + 1)}
                className="inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <span>Next</span>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
