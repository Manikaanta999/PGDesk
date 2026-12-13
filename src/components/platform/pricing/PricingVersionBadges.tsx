import React from 'react';
import type { PricingOffer, PricingVersionStatus } from '../../../lib/types/pricing';

export function PricingOfferBadge({ offer }: { offer: PricingOffer }) {
  const isLaunch = offer === 'LAUNCH';
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${
        isLaunch
          ? 'bg-emerald-50 text-teal-800 ring-1 ring-inset ring-teal-600/20 dark:bg-teal-950/60 dark:text-emerald-300 dark:ring-teal-500/30'
          : 'bg-slate-100 text-slate-800 ring-1 ring-inset ring-slate-300/70 dark:bg-slate-800 dark:text-slate-200 dark:ring-slate-700'
      }`}
    >
      {isLaunch ? 'Launch' : 'Standard'}
    </span>
  );
}

export function PricingStatusBadge({ status }: { status: PricingVersionStatus }) {
  if (status === 'PUBLISHED') {
    return (
      <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 ring-1 ring-inset ring-emerald-600/20 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-500/30">
        Published
      </span>
    );
  }
  if (status === 'DRAFT') {
    return (
      <span className="inline-flex items-center rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800 ring-1 ring-inset ring-amber-600/20 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-500/30">
        Draft
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-600 ring-1 ring-inset ring-slate-300/70 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700">
      Retired
    </span>
  );
}
