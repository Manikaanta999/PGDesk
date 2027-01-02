import React, { useEffect, useState } from 'react';
import { MessageCircle, X } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { isExternalMessagingDisabled } from '../../lib/format';
import {
  buildFestivalGroupWhatsappUrl,
  dismissFestival,
  isFestivalDismissed,
  resolveActiveFestival,
} from '../../lib/festivals';

export interface FestivalWishBannerProps {
  variant?: 'owner' | 'student' | 'subtle' | 'landing';
  hostelName?: string | null;
  className?: string;
}

export function FestivalWishBanner({
  variant = 'owner',
  hostelName,
  className = '',
}: FestivalWishBannerProps) {
  const { user, organization } = useAuth();
  const { language } = useLanguage();
  const location = useLocation();
  const [dismissVersion, setDismissVersion] = useState(0);

  const allowPreview =
    Boolean(import.meta.env?.DEV) ||
    user?.role === 'OWNER' ||
    user?.role === 'MANAGER' ||
    user?.role === 'ADMIN';

  const activeFestival = resolveActiveFestival({
    search: location.search,
    allowPreview,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onVisibilityChange = () => setDismissVersion((v) => v + 1);
    window.addEventListener('pgmantra:festival-visibility-changed', onVisibilityChange);
    return () => {
      window.removeEventListener('pgmantra:festival-visibility-changed', onVisibilityChange);
    };
  }, []);

  void dismissVersion;
  if (!activeFestival) return null;
  if (!activeFestival.isPreview && isFestivalDismissed(activeFestival.id, activeFestival.year)) {
    return null;
  }

  const isTe = language === 'te';
  const resolvedHostel = hostelName?.trim() || organization?.name || 'Our Hostel';
  const wishText =
    variant === 'student'
      ? isTe
        ? activeFestival.resolvedWishStudentTe
        : activeFestival.resolvedWishStudentEn
      : isTe
        ? activeFestival.resolvedWishOwnerTe
        : activeFestival.resolvedWishOwnerEn;

  const whatsappUrl = buildFestivalGroupWhatsappUrl({
    festival: activeFestival,
    hostelName: resolvedHostel,
    language: isTe ? 'te' : 'en',
  });

  if (variant === 'subtle') {
    return (
      <div
        data-testid="festival-wish-banner"
        className={`flex items-center justify-between gap-2 rounded-xl border border-emerald-500/25 bg-white/80 px-3 py-2 text-xs text-slate-700 backdrop-blur-md dark:border-emerald-500/25 dark:bg-[#091120]/85 dark:text-slate-200 ${className}`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span aria-hidden="true" className="text-sm">
            {activeFestival.icon}
          </span>
          <p className="truncate font-medium">{wishText}</p>
        </div>
        <button
          type="button"
          aria-label="Dismiss seasonal greeting"
          onClick={() => dismissFestival(activeFestival.id, activeFestival.year)}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label={isTe ? activeFestival.displayNameTe : activeFestival.displayNameEn}
      data-testid="festival-wish-banner"
      className={`flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-emerald-500/25 bg-white/85 px-3.5 py-2.5 shadow-sm backdrop-blur-md dark:border-emerald-400/25 dark:bg-[#091120]/85 ${className}`}
      style={{
        boxShadow: `0 4px 18px -6px ${activeFestival.accentColor}26`,
      }}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span
          aria-hidden="true"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-base"
          style={{ backgroundColor: `${activeFestival.accentColor}1F` }}
        >
          {activeFestival.icon}
        </span>
        <div className="min-w-0">
          <p className="text-xs font-semibold text-slate-900 dark:text-white">
            {wishText}
          </p>
          {activeFestival.isPreview && (
            <p className="text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
              Preview mode ({activeFestival.id})
            </p>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {variant === 'owner' && !isExternalMessagingDisabled() && (
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[34px] items-center gap-1.5 rounded-full bg-[#065F46] px-3 py-1 text-[11px] font-semibold text-white transition hover:bg-[#064E3B] dark:bg-emerald-600 dark:hover:bg-emerald-500"
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isTe ? 'గ్రూప్‌కు శుభాకాంక్షలు' : 'Wish Hostel Group'}</span>
          </a>
        )}
        <button
          type="button"
          aria-label={isTe ? 'శుభాకాంక్షలను దాచు' : 'Dismiss festival greeting'}
          onClick={() => dismissFestival(activeFestival.id, activeFestival.year)}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
