import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import {
  isFestivalDismissed,
  resolveActiveFestival,
  type FestivalEffectType,
} from '../../lib/festivals';

interface AmbientNodeSpec {
  id: number;
  leftPct: number;
  topPct: number;
  sizePx: number;
  delaySec: number;
  durationSec: number;
  color: string;
}

const SPARKLE_NODES: readonly AmbientNodeSpec[] = [
  { id: 1, leftPct: 4, topPct: 6, sizePx: 14, delaySec: 0, durationSec: 16, color: '#10B981' },
  { id: 2, leftPct: 14, topPct: 11, sizePx: 10, delaySec: -4, durationSec: 19, color: '#FBBF24' },
  { id: 3, leftPct: 86, topPct: 8, sizePx: 14, delaySec: -2, durationSec: 17, color: '#10B981' },
  { id: 4, leftPct: 93, topPct: 13, sizePx: 11, delaySec: -8, durationSec: 21, color: '#FBBF24' },
  { id: 5, leftPct: 6, topPct: 42, sizePx: 11, delaySec: -6, durationSec: 22, color: '#34D399' },
  { id: 6, leftPct: 94, topPct: 46, sizePx: 12, delaySec: -10, durationSec: 20, color: '#FBBF24' },
  { id: 7, leftPct: 5, topPct: 74, sizePx: 10, delaySec: -3, durationSec: 18, color: '#10B981' },
  { id: 8, leftPct: 92, topPct: 76, sizePx: 13, delaySec: -7, durationSec: 23, color: '#34D399' },
];

const KITE_NODES: readonly AmbientNodeSpec[] = [
  { id: 1, leftPct: 4, topPct: 16, sizePx: 22, delaySec: 0, durationSec: 18, color: '#F59E0B' },
  { id: 2, leftPct: 12, topPct: 10, sizePx: 18, delaySec: -5, durationSec: 22, color: '#10B981' },
  { id: 3, leftPct: 88, topPct: 14, sizePx: 22, delaySec: -3, durationSec: 20, color: '#F97316' },
  { id: 4, leftPct: 94, topPct: 24, sizePx: 16, delaySec: -9, durationSec: 24, color: '#38BDF8' },
  { id: 5, leftPct: 6, topPct: 68, sizePx: 18, delaySec: -7, durationSec: 21, color: '#F59E0B' },
];

const DIYA_NODES: readonly AmbientNodeSpec[] = [
  { id: 1, leftPct: 4, topPct: 14, sizePx: 20, delaySec: 0, durationSec: 16, color: '#F59E0B' },
  { id: 2, leftPct: 11, topPct: 9, sizePx: 16, delaySec: -3, durationSec: 20, color: '#FBBF24' },
  { id: 3, leftPct: 88, topPct: 12, sizePx: 20, delaySec: -6, durationSec: 18, color: '#F59E0B' },
  { id: 4, leftPct: 94, topPct: 18, sizePx: 16, delaySec: -2, durationSec: 22, color: '#FB923C' },
  { id: 5, leftPct: 5, topPct: 55, sizePx: 18, delaySec: -8, durationSec: 19, color: '#FBBF24' },
  { id: 6, leftPct: 93, topPct: 60, sizePx: 18, delaySec: -4, durationSec: 23, color: '#F59E0B' },
  { id: 7, leftPct: 7, topPct: 82, sizePx: 14, delaySec: -11, durationSec: 17, color: '#FBBF24' },
  { id: 8, leftPct: 90, topPct: 80, sizePx: 14, delaySec: -1, durationSec: 21, color: '#FB923C' },
];

const COLOR_ORB_NODES: readonly AmbientNodeSpec[] = [
  { id: 1, leftPct: 3, topPct: 6, sizePx: 96, delaySec: 0, durationSec: 18, color: '#EC4899' },
  { id: 2, leftPct: 91, topPct: 8, sizePx: 108, delaySec: -6, durationSec: 20, color: '#10B981' },
  { id: 3, leftPct: 2, topPct: 72, sizePx: 92, delaySec: -4, durationSec: 22, color: '#F59E0B' },
  { id: 4, leftPct: 90, topPct: 70, sizePx: 104, delaySec: -9, durationSec: 19, color: '#38BDF8' },
];

const PETAL_NODES: readonly AmbientNodeSpec[] = [
  { id: 1, leftPct: 5, topPct: 8, sizePx: 14, delaySec: 0, durationSec: 16, color: '#F59E0B' },
  { id: 2, leftPct: 14, topPct: 14, sizePx: 12, delaySec: -5, durationSec: 19, color: '#10B981' },
  { id: 3, leftPct: 85, topPct: 10, sizePx: 14, delaySec: -3, durationSec: 18, color: '#F97316' },
  { id: 4, leftPct: 93, topPct: 16, sizePx: 12, delaySec: -8, durationSec: 22, color: '#F59E0B' },
  { id: 5, leftPct: 6, topPct: 48, sizePx: 13, delaySec: -6, durationSec: 20, color: '#10B981' },
  { id: 6, leftPct: 92, topPct: 52, sizePx: 13, delaySec: -10, durationSec: 24, color: '#F97316' },
  { id: 7, leftPct: 4, topPct: 78, sizePx: 11, delaySec: -2, durationSec: 17, color: '#F59E0B' },
  { id: 8, leftPct: 94, topPct: 76, sizePx: 11, delaySec: -7, durationSec: 21, color: '#10B981' },
];

const SNOW_NODES: readonly AmbientNodeSpec[] = Array.from({ length: 12 }, (_, idx) => ({
  id: idx + 1,
  leftPct: idx < 6 ? 2 + idx * 3 : 82 + (idx - 6) * 3,
  topPct: 6 + (idx % 5) * 16,
  sizePx: 6 + (idx % 3) * 2,
  delaySec: -(idx * 1.8),
  durationSec: 15 + (idx % 5) * 2,
  color: '#E2E8F0',
}));

function renderShape(effectType: FestivalEffectType, spec: AmbientNodeSpec) {
  if (effectType === 'colors') {
    return (
      <span
        className="block rounded-full blur-2xl"
        style={{
          width: spec.sizePx,
          height: spec.sizePx,
          backgroundColor: spec.color,
        }}
      />
    );
  }

  if (effectType === 'snow') {
    return (
      <span
        className="block rounded-full"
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
        <path d="M12 20L9 23M12 20L15 23" stroke={spec.color} strokeWidth="1.4" strokeLinecap="round" />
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

  return (
    <svg width={spec.sizePx} height={spec.sizePx} viewBox="0 0 24 24" fill="none">
      <path
        d="M12 2L14.2 9.8L22 12L14.2 14.2L12 22L9.8 14.2L2 12L9.8 9.8L12 2Z"
        fill={spec.color}
      />
    </svg>
  );
}

export function FestivalAmbientLayer() {
  const { user } = useAuth();
  const location = useLocation();
  const [dismissVersion, setDismissVersion] = useState(0);
  const [hasOpenModal, setHasOpenModal] = useState(false);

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

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const checkModal = () => {
      setHasOpenModal(Boolean(document.querySelector('[role="dialog"][aria-modal="true"]')));
    };
    checkModal();
    const observer = new MutationObserver(checkModal);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, []);

  void dismissVersion;
  if (!activeFestival || hasOpenModal) return null;
  if (!activeFestival.isPreview && isFestivalDismissed(activeFestival.id, activeFestival.year)) {
    return null;
  }

  const effect = activeFestival.effectType;
  const nodes =
    effect === 'kites'
      ? KITE_NODES
      : effect === 'diyas'
        ? DIYA_NODES
        : effect === 'colors'
          ? COLOR_ORB_NODES
          : effect === 'snow'
            ? SNOW_NODES
            : effect === 'petals' || effect === 'tricolor'
              ? PETAL_NODES
              : SPARKLE_NODES;

  const animClass =
    effect === 'kites' || effect === 'diyas'
      ? 'pg-festival-drift-up'
      : effect === 'snow' || effect === 'petals'
        ? 'pg-festival-drift-down'
        : 'pg-festival-float-gentle';

  return (
    <div
      aria-hidden="true"
      data-testid="festival-ambient-layer"
      data-festival-id={activeFestival.id}
      className="pg-festival-ambient pointer-events-none fixed inset-0 z-0 overflow-hidden select-none opacity-12 dark:opacity-11"
    >
      {effect === 'tricolor' && (
        <div
          className="h-[3px] w-full opacity-80"
          style={{
            background: 'linear-gradient(90deg, #FF9933 0%, #FFFFFF 50%, #138808 100%)',
          }}
        />
      )}

      {effect === 'crescent' && (
        <div className="pg-festival-float-gentle absolute right-4 top-5 sm:right-10 sm:top-8">
          <svg width="42" height="42" viewBox="0 0 36 36" fill="none">
            <path
              d="M25.5 23.4A11.2 11.2 0 0 1 13.6 6.2a11.4 11.4 0 1 0 14.7 15.6 11 11 0 0 1-2.8 1.6Z"
              fill="#FBBF24"
            />
            <path
              d="M27 8L28 11L31 12L28 13L27 16L26 13L23 12L26 11L27 8Z"
              fill="#FDE68A"
            />
          </svg>
        </div>
      )}

      {nodes.map((spec) => (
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
          {renderShape(effect, spec)}
        </span>
      ))}
    </div>
  );
}
