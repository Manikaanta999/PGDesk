import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  isFestivalDismissed,
  isFestivalThemesEnabled,
  resolveActiveFestival,
  type FestivalEffectType,
} from '../../lib/festivals';

interface HeaderMotifSpec {
  id: number;
  leftPct: number;
  topPct: number;
  sizePx: number;
  delaySec: number;
  durationSec: number;
  color: string;
}

const PALETTES: Record<FestivalEffectType, string[]> = {
  sparkles: ['#10B981', '#059669', '#F59E0B', '#38BDF8'],
  kites: ['#F59E0B', '#10B981', '#0EA5E9', '#FB923C'],
  diyas: ['#F59E0B', '#FBBF24', '#FB923C', '#10B981'],
  colors: ['#EC4899', '#10B981', '#F59E0B', '#38BDF8'],
  tricolor: ['#FF9933', '#FFFFFF', '#138808'],
  crescent: ['#FBBF24', '#FDE68A', '#10B981'],
  petals: ['#F59E0B', '#10B981', '#FB923C'],
  snow: ['#94A3B8', '#10B981', '#E2E8F0'],
};

function buildHeaderMotifs(effectType: FestivalEffectType): HeaderMotifSpec[] {
  const colors = PALETTES[effectType];
  // Positioned near outer header/corner edges so central titles & buttons remain clear
  const positions: Array<[number, number]> = [
    [3, 12],
    [9, 36],
    [16, 16],
    [82, 14],
    [89, 32],
    [95, 10],
    [6, 56],
    [93, 52],
  ];
  return positions.map(([leftPct, topPct], i) => ({
    id: i + 1,
    leftPct,
    topPct,
    sizePx: effectType === 'colors' ? 68 + (i % 2) * 20 : 14 + (i % 3) * 4,
    delaySec: -(i * 1.9),
    durationSec: 10 + (i % 4) * 2,
    color: colors[i % colors.length]!,
  }));
}

function renderMotif(effectType: FestivalEffectType, spec: HeaderMotifSpec) {
  if (effectType === 'colors') {
    return (
      <span
        className="block rounded-full blur-xl"
        style={{
          width: spec.sizePx,
          height: spec.sizePx,
          backgroundColor: spec.color,
        }}
      />
    );
  }

  if (effectType === 'kites') {
    return (
      <svg width={spec.sizePx} height={spec.sizePx} viewBox="0 0 24 24" fill="none">
        <polygon points="12,2 21,10 12,20 3,10" fill={spec.color} />
        <path d="M12 20L9 23M12 20L15 23" stroke={spec.color} strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    );
  }

  if (effectType === 'diyas') {
    return (
      <svg width={spec.sizePx} height={spec.sizePx} viewBox="0 0 24 24" fill="none">
        <path d="M12 3C13.8 6 15 8 15 9.8C15 11.5 13.7 13 12 13C10.3 13 9 11.5 9 9.8C9 8 10.2 6 12 3Z" fill="#FBBF24" />
        <path d="M4 15H20C19.2 18.4 16 20.5 12 20.5C8 20.5 4.8 18.4 4 15Z" fill={spec.color} />
      </svg>
    );
  }

  if (effectType === 'petals' || effectType === 'tricolor') {
    return (
      <svg width={spec.sizePx} height={spec.sizePx} viewBox="0 0 20 20" fill="none">
        <path d="M10 2C14 5.5 15 10.5 10 17.5C5 10.5 6 5.5 10 2Z" fill={spec.color} />
      </svg>
    );
  }

  if (effectType === 'snow') {
    return (
      <span
        className="block rounded-full"
        style={{
          width: Math.max(5, Math.round(spec.sizePx * 0.4)),
          height: Math.max(5, Math.round(spec.sizePx * 0.4)),
          backgroundColor: spec.color,
        }}
      />
    );
  }

  return (
    <svg width={spec.sizePx} height={spec.sizePx} viewBox="0 0 24 24" fill="none">
      <path d="M12 2L14.2 9.8L22 12L14.2 14.2L12 22L9.8 14.2L2 12L9.8 9.8L12 2Z" fill={spec.color} />
    </svg>
  );
}

export function FestivalAmbientLayer({ className = '' }: { className?: string }) {
  const location = useLocation();
  const [dismissVersion, setDismissVersion] = useState(0);
  const [tabHidden, setTabHidden] = useState(() =>
    typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false
  );

  const activeFestival = resolveActiveFestival({
    search: location.search,
    allowPreview: true,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onVisibilityChange = () => setDismissVersion((v) => v + 1);
    const onTabVisibility = () => {
      setTabHidden(document.visibilityState === 'hidden');
    };
    window.addEventListener('pgmantra:festival-visibility-changed', onVisibilityChange);
    document.addEventListener('visibilitychange', onTabVisibility);
    return () => {
      window.removeEventListener('pgmantra:festival-visibility-changed', onVisibilityChange);
      document.removeEventListener('visibilitychange', onTabVisibility);
    };
  }, []);

  void dismissVersion;
  if (!activeFestival) return null;
  if (!isFestivalThemesEnabled() && !activeFestival.isPreview) return null;
  if (!activeFestival.isPreview && isFestivalDismissed(activeFestival.id, activeFestival.year)) {
    return null;
  }

  const effect = activeFestival.effectType;
  const motifs = buildHeaderMotifs(effect);
  const animClass =
    effect === 'kites' || effect === 'diyas'
      ? 'pg-festival-drift-up'
      : effect === 'snow' || effect === 'petals' || effect === 'tricolor'
        ? 'pg-festival-drift-down'
        : 'pg-festival-float-gentle';

  return (
    <div
      aria-hidden="true"
      data-testid="festival-ambient-layer"
      data-festival-id={activeFestival.id}
      className={`pg-festival-ambient pointer-events-none absolute inset-0 z-0 overflow-hidden select-none opacity-[0.15] dark:opacity-[0.14] ${
        tabHidden ? 'pg-festival-paused' : ''
      } ${className}`}
      style={{
        maskImage: 'linear-gradient(to bottom, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0) 85%)',
        WebkitMaskImage: 'linear-gradient(to bottom, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0) 85%)',
      }}
    >
      {effect === 'tricolor' && (
        <div
          className="h-[2px] w-full"
          style={{
            background: 'linear-gradient(90deg, #FF9933 0%, #FFFFFF 50%, #138808 100%)',
          }}
        />
      )}

      {effect === 'crescent' && (
        <div className="pg-festival-float-gentle absolute right-6 top-3">
          <svg width="28" height="28" viewBox="0 0 36 36" fill="none">
            <path
              d="M25.5 23.4A11.2 11.2 0 0 1 13.6 6.2a11.4 11.4 0 1 0 14.7 15.6 11 11 0 0 1-2.8 1.6Z"
              fill="#FBBF24"
            />
          </svg>
        </div>
      )}

      {motifs.map((spec) => (
        <span
          key={`${activeFestival.id}-${spec.id}`}
          className={`absolute ${animClass}`}
          style={{
            left: `${spec.leftPct}%`,
            top: `${spec.topPct}%`,
            animationDelay: `${spec.delaySec}s`,
            animationDuration: `${spec.durationSec}s`,
          }}
        >
          {renderMotif(effect, spec)}
        </span>
      ))}
    </div>
  );
}
