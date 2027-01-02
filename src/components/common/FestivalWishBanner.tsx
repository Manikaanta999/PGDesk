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
  isFestivalThemesEnabled,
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
  const { organization } = useAuth();
  const { language } = useLanguage();
  const location = useLocation();
  const [dismissVersion, setDismissVersion] = useState(0);
  const [displayedLang, setDisplayedLang] = useState<'en' | 'te'>(language);
  const [crossfading, setCrossfading] = useState(false);

  const activeFestival = resolveActiveFestival({
    search: location.search,
    allowPreview: true,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onVisibilityChange = () => setDismissVersion((v) => v + 1);
    window.addEventListener('pgmantra:festival-visibility-changed', onVisibilityChange);
    return () => {
      window.removeEventListener('pgmantra:festival-visibility-changed', onVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (language === displayedLang) return;
    setCrossfading(true);
    const timer = window.setTimeout(() => {
      setDisplayedLang(language);
      setCrossfading(false);
    }, 90);
    return () => window.clearTimeout(timer);
  }, [language, displayedLang]);

  void dismissVersion;
  if (!activeFestival) return null;
  if (!isFestivalThemesEnabled() && !activeFestival.isPreview) return null;
  if (!activeFestival.isPreview && isFestivalDismissed(activeFestival.id, activeFestival.year)) {
    return null;
  }

  const isTe = displayedLang === 'te';
  const resolvedHostel = hostelName?.trim() || organization?.name || 'Our Hostel';
  const wishText = activeFestival.isPeakDay
    ? variant === 'student'
      ? isTe
        ? activeFestival.resolvedWishStudentTe
        : activeFestival.resolvedWishStudentEn
      : isTe
        ? activeFestival.resolvedWishOwnerTe
        : activeFestival.resolvedWishOwnerEn
    : isTe
      ? activeFestival.quietLabelTe
      : activeFestival.quietLabelEn;

  const whatsappUrl = buildFestivalGroupWhatsappUrl({
    festival: activeFestival,
    hostelName: resolvedHostel,
    language: isTe ? 'te' : 'en',
  });

  const labelFadeClass = `transition-opacity duration-[180ms] ease-out ${
    crossfading ? 'opacity-0' : 'opacity-100'
  }`;

  if (variant === 'subtle' || !activeFestival.isPeakDay) {
    return (
      <div
        data-testid="festival-wish-banner"
        className={`inline-flex max-w-full items-center gap-1.5 rounded-full border border-emerald-500/25 bg-white/80 px-2.5 py-1 text-[11px] font-medium text-slate-700 backdrop-blur-md dark:border-emerald-400/20 dark:bg-[#091120]/80 dark:text-slate-300 ${className}`}
      >
        <span aria-hidden="true" className="shrink-0 text-xs">
          {activeFestival.icon}
        </span>
        <span className={`min-w-0 truncate ${labelFadeClass}`}>{wishText}</span>
        <button
          type="button"
          aria-label={isTe ? 'శుభాకాంక్షలను దాచు' : 'Dismiss seasonal badge'}
          onClick={() => dismissFestival(activeFestival.id, activeFestival.year)}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-200/60 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
        >
          <X className="h-3 w-3" />
        </button>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label={isTe ? activeFestival.displayNameTe : activeFestival.displayNameEn}
      data-testid="festival-wish-banner"
      className={`inline-flex max-w-full items-center gap-2 rounded-full border border-emerald-500/25 bg-white/80 py-1 pl-2 pr-1.5 text-xs text-slate-800 backdrop-blur-md dark:border-emerald-400/25 dark:bg-[#091120]/80 dark:text-slate-100 ${className}`}
    >
      <span
        aria-hidden="true"
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs"
        style={{ backgroundColor: `${activeFestival.accentColor}22` }}
      >
        {activeFestival.icon}
      </span>

      <span className={`min-w-0 truncate text-xs font-medium ${labelFadeClass}`}>
        {wishText}
      </span>

      {variant === 'owner' && !isExternalMessagingDisabled() && (
        <a
          href={whatsappUrl}
          target="_blank"
          rel="noopener noreferrer"
          className={`inline-flex min-h-[26px] shrink-0 items-center gap-1 rounded-full bg-[#065F46]/90 px-2.5 py-0.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#064E3B] dark:bg-emerald-600/90 dark:hover:bg-emerald-500 ${labelFadeClass}`}
        >
          <MessageCircle className="h-3 w-3" aria-hidden="true" />
          <span className="hidden sm:inline">
            {isTe ? 'గ్రూప్‌కు శుభాకాంక్షలు' : 'Wish Hostel Group'}
          </span>
        </a>
      )}

      <button
        type="button"
        aria-label={isTe ? 'శుభాకాంక్షలను దాచు' : 'Dismiss festival greeting'}
        onClick={() => dismissFestival(activeFestival.id, activeFestival.year)}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-slate-400 transition-colors hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
