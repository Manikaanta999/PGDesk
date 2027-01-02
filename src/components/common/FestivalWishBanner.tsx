import React, { useEffect, useState } from 'react';
import { MessageCircle, Sparkles, X } from 'lucide-react';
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
  const { organization } = useAuth();
  const { language } = useLanguage();
  const location = useLocation();
  const [dismissVersion, setDismissVersion] = useState(0);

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

  const replayCelebration = () => {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('pgmantra:festival-replay-burst'));
  };

  if (variant === 'subtle') {
    return (
      <div
        data-testid="festival-wish-banner"
        className={`relative overflow-hidden flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-xs text-slate-900 backdrop-blur-md dark:text-white ${className}`}
        style={{
          borderColor: `${activeFestival.accentColor}66`,
          background: `linear-gradient(120deg, ${activeFestival.accentColor}20 0%, rgba(251,191,36,0.14) 100%)`,
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={replayCelebration}
            title="Replay festive celebration"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white/70 text-sm shadow-sm dark:bg-slate-900/70"
          >
            {activeFestival.icon}
          </button>
          <p className="truncate font-semibold">{wishText}</p>
        </div>
        <button
          type="button"
          aria-label="Dismiss seasonal greeting"
          onClick={() => dismissFestival(activeFestival.id, activeFestival.year)}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-white/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10"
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
      className={`relative overflow-hidden flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border px-4 py-3 shadow-md backdrop-blur-md ${className}`}
      style={{
        borderColor: `${activeFestival.accentColor}75`,
        background: `linear-gradient(115deg, ${activeFestival.accentColor}24 0%, rgba(16,185,129,0.14) 50%, rgba(251,191,36,0.18) 100%)`,
        boxShadow: `0 8px 26px -8px ${activeFestival.accentColor}55`,
      }}
    >
      {/* Animated shimmer highlight across banner */}
      <div
        aria-hidden="true"
        className="pg-festival-shimmer pointer-events-none absolute inset-y-0 w-1/3 bg-gradient-to-r from-transparent via-white/25 to-transparent dark:via-white/10"
      />

      <div className="relative z-10 flex min-w-0 flex-1 items-center gap-3">
        <button
          type="button"
          onClick={replayCelebration}
          title={isTe ? 'వేడుక మళ్ళీ చూడండి' : 'Replay festival celebration'}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-xl shadow-sm transition-transform hover:scale-105 active:scale-95"
          style={{
            backgroundColor: `${activeFestival.accentColor}30`,
            boxShadow: `0 0 12px ${activeFestival.accentColor}55`,
          }}
        >
          <span aria-hidden="true">{activeFestival.icon}</span>
        </button>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-900 dark:text-white"
              style={{ backgroundColor: `${activeFestival.accentColor}35` }}
            >
              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
              {isTe ? activeFestival.displayNameTe : activeFestival.displayNameEn}
            </span>
            {activeFestival.isPreview && (
              <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                Preview ({activeFestival.id})
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs font-semibold text-slate-900 sm:text-sm dark:text-white">
            {wishText}
          </p>
        </div>
      </div>

      <div className="relative z-10 flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={replayCelebration}
          aria-label="Replay celebration animation"
          className="inline-flex min-h-[36px] items-center gap-1 rounded-full border border-slate-300/60 bg-white/75 px-2.5 py-1 text-[11px] font-semibold text-slate-800 transition hover:bg-white dark:border-white/20 dark:bg-slate-900/70 dark:text-slate-100 dark:hover:bg-slate-800"
        >
          <Sparkles className="h-3 w-3" style={{ color: activeFestival.accentColor }} aria-hidden="true" />
          <span className="hidden sm:inline">{isTe ? 'మళ్ళీ చూడండి' : 'Celebrate'}</span>
        </button>

        {variant === 'owner' && !isExternalMessagingDisabled() && (
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full bg-[#065F46] px-3.5 py-1.5 text-[11px] font-semibold text-white shadow-sm transition hover:bg-[#064E3B] dark:bg-emerald-600 dark:hover:bg-emerald-500"
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isTe ? 'గ్రూప్‌కు శుభాకాంక్షలు' : 'Wish Hostel Group'}</span>
          </a>
        )}
        <button
          type="button"
          aria-label={isTe ? 'శుభాకాంక్షలను దాచు' : 'Dismiss festival greeting'}
          onClick={() => dismissFestival(activeFestival.id, activeFestival.year)}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-500 transition hover:bg-white/60 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-white/10"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
