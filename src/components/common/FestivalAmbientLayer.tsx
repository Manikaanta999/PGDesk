import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  isFestivalDismissed,
  resolveActiveFestival,
  type FestivalEffectType,
} from '../../lib/festivals';

interface AmbientParticleSpec {
  id: number;
  leftPct: number;
  topPct: number;
  sizePx: number;
  delaySec: number;
  durationSec: number;
  color: string;
  secondaryColor: string;
}

interface BurstPieceSpec {
  id: number;
  leftPct: number;
  sizePx: number;
  delaySec: number;
  durationSec: number;
  color: string;
  shape: 'ribbon' | 'star' | 'circle';
}

const PALETTES: Record<FestivalEffectType, string[]> = {
  sparkles: ['#10B981', '#FBBF24', '#38BDF8', '#F472B6', '#A78BFA'],
  kites: ['#F59E0B', '#10B981', '#EC4899', '#38BDF8', '#EF4444'],
  diyas: ['#FBBF24', '#F59E0B', '#FB923C', '#F43F5E', '#FDE047'],
  colors: ['#EC4899', '#10B981', '#FACC15', '#38BDF8', '#8B5CF6', '#FB7185'],
  tricolor: ['#FF9933', '#FFFFFF', '#138808', '#FBBF24'],
  crescent: ['#FBBF24', '#FDE68A', '#10B981', '#38BDF8'],
  petals: ['#F59E0B', '#FB923C', '#10B981', '#FACC15', '#EC4899'],
  snow: ['#E2E8F0', '#10B981', '#F43F5E', '#FBBF24'],
};

function buildContinuousNodes(effectType: FestivalEffectType): AmbientParticleSpec[] {
  const colors = PALETTES[effectType];
  return Array.from({ length: 18 }, (_, i) => ({
    id: i + 1,
    leftPct: ((i * 19 + 5) % 94) + 3,
    topPct: ((i * 23 + 7) % 82) + 4,
    sizePx:
      effectType === 'colors'
        ? 95 + (i % 4) * 26
        : effectType === 'kites'
          ? 24 + (i % 3) * 7
          : effectType === 'diyas'
            ? 22 + (i % 3) * 5
            : 16 + (i % 4) * 5,
    delaySec: -((i * 1.15) % 10),
    durationSec:
      effectType === 'sparkles' || effectType === 'crescent'
        ? 3.2 + (i % 5) * 0.9
        : 9 + (i % 5) * 1.8,
    color: colors[i % colors.length]!,
    secondaryColor: colors[(i + 1) % colors.length]!,
  }));
}

function buildBurstNodes(effectType: FestivalEffectType): BurstPieceSpec[] {
  const colors = PALETTES[effectType];
  const shapes: BurstPieceSpec['shape'][] = ['ribbon', 'star', 'circle'];
  return Array.from({ length: 24 }, (_, i) => ({
    id: i + 1,
    leftPct: ((i * 41 + 6) % 92) + 4,
    sizePx: 10 + (i % 4) * 4,
    delaySec: (i % 8) * 0.14,
    durationSec: 2.8 + (i % 5) * 0.45,
    color: colors[i % colors.length]!,
    shape: shapes[i % shapes.length]!,
  }));
}

function renderContinuousGraphic(effectType: FestivalEffectType, spec: AmbientParticleSpec) {
  if (effectType === 'colors') {
    return (
      <span
        className="block rounded-full blur-2xl"
        style={{
          width: spec.sizePx,
          height: spec.sizePx,
          opacity: 0.42,
          background: `radial-gradient(circle, ${spec.color} 0%, ${spec.secondaryColor}40 55%, transparent 100%)`,
        }}
      />
    );
  }

  if (effectType === 'kites') {
    return (
      <svg
        width={spec.sizePx}
        height={spec.sizePx * 1.25}
        viewBox="0 0 28 36"
        fill="none"
        style={{ filter: `drop-shadow(0 0 6px ${spec.color}88)` }}
      >
        <polygon points="14,2 25,13 14,26 3,13" fill={spec.color} />
        <polygon points="14,2 25,13 14,13" fill={spec.secondaryColor} fillOpacity="0.65" />
        <line x1="14" y1="2" x2="14" y2="26" stroke="#FFFFFF" strokeOpacity="0.6" strokeWidth="1" />
        <path d="M14 26Q10 30 15 34M14 26Q18 30 12 34" stroke={spec.color} strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }

  if (effectType === 'diyas') {
    return (
      <svg
        width={spec.sizePx}
        height={spec.sizePx}
        viewBox="0 0 28 28"
        fill="none"
        style={{ filter: `drop-shadow(0 0 8px #FBBF24AA)` }}
      >
        <path
          d="M14 2C16.8 6 18.2 8.4 18.2 10.6C18.2 12.9 16.3 14.8 14 14.8C11.7 14.8 9.8 12.9 9.8 10.6C9.8 8.4 11.2 6 14 2Z"
          fill="#FDE047"
        />
        <path d="M14 5.5C15.3 7.6 16 9 16 10.2C16 11.3 15.1 12.2 14 12.2C12.9 12.2 12 11.3 12 10.2C12 9 12.7 7.6 14 5.5Z" fill="#FB923C" />
        <path d="M4 17H24C22.8 21.5 18.8 24.5 14 24.5C9.2 24.5 5.2 21.5 4 17Z" fill={spec.color} />
      </svg>
    );
  }

  if (effectType === 'petals' || effectType === 'tricolor') {
    return (
      <svg
        width={spec.sizePx}
        height={spec.sizePx}
        viewBox="0 0 24 24"
        fill="none"
        style={{ filter: `drop-shadow(0 0 5px ${spec.color}66)` }}
      >
        <path d="M12 2C17 6 18.5 13 12 21C5.5 13 7 6 12 2Z" fill={spec.color} />
        <path d="M12 4C14.5 7.5 15 12.5 12 18" stroke="#FFFFFF" strokeOpacity="0.45" strokeWidth="1.2" />
      </svg>
    );
  }

  if (effectType === 'snow') {
    return (
      <svg
        width={spec.sizePx}
        height={spec.sizePx}
        viewBox="0 0 24 24"
        fill="none"
        style={{ filter: `drop-shadow(0 0 6px ${spec.color}88)` }}
      >
        <path
          d="M12 2V22M2 12H22M4.9 4.9L19.1 19.1M19.1 4.9L4.9 19.1"
          stroke={spec.color}
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  return (
    <svg
      width={spec.sizePx}
      height={spec.sizePx}
      viewBox="0 0 24 24"
      fill="none"
      style={{ filter: `drop-shadow(0 0 7px ${spec.color}B0)` }}
    >
      <path
        d="M12 1L14.6 9.4L23 12L14.6 14.6L12 23L9.4 14.6L1 12L9.4 9.4L12 1Z"
        fill={spec.color}
      />
      <circle cx="12" cy="12" r="2.2" fill="#FFFFFF" fillOpacity="0.8" />
    </svg>
  );
}

export function FestivalAmbientLayer() {
  const location = useLocation();
  const [dismissVersion, setDismissVersion] = useState(0);
  const [burstKey, setBurstKey] = useState(1);
  const [showBurst, setShowBurst] = useState(true);

  const activeFestival = resolveActiveFestival({
    search: location.search,
    allowPreview: true,
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onVisibilityChange = () => setDismissVersion((v) => v + 1);
    const onReplayBurst = () => {
      setShowBurst(true);
      setBurstKey((k) => k + 1);
    };
    window.addEventListener('pgmantra:festival-visibility-changed', onVisibilityChange);
    window.addEventListener('pgmantra:festival-replay-burst', onReplayBurst);
    return () => {
      window.removeEventListener('pgmantra:festival-visibility-changed', onVisibilityChange);
      window.removeEventListener('pgmantra:festival-replay-burst', onReplayBurst);
    };
  }, []);

  useEffect(() => {
    if (!activeFestival) return;
    setShowBurst(true);
    const timer = window.setTimeout(() => setShowBurst(false), 4800);
    return () => window.clearTimeout(timer);
  }, [activeFestival?.id, burstKey]);

  void dismissVersion;
  if (!activeFestival) return null;
  if (!activeFestival.isPreview && isFestivalDismissed(activeFestival.id, activeFestival.year)) {
    return null;
  }

  const effect = activeFestival.effectType;
  const nodes = buildContinuousNodes(effect);
  const burstNodes = buildBurstNodes(effect);

  const animClass =
    effect === 'kites' || effect === 'diyas'
      ? 'pg-festival-drift-up'
      : effect === 'snow' || effect === 'petals' || effect === 'tricolor' || effect === 'colors'
        ? 'pg-festival-drift-down'
        : 'pg-festival-float-gentle';

  return (
    <div
      aria-hidden="true"
      data-testid="festival-ambient-layer"
      data-festival-id={activeFestival.id}
      className="pg-festival-ambient pointer-events-none fixed inset-0 z-40 overflow-hidden select-none"
    >
      {/* Top celebration glow bar */}
      <div
        className="h-[3px] w-full"
        style={{
          background:
            effect === 'tricolor'
              ? 'linear-gradient(90deg, #FF9933 0%, #FFFFFF 50%, #138808 100%)'
              : `linear-gradient(90deg, transparent 0%, ${activeFestival.accentColor} 30%, #FBBF24 50%, ${activeFestival.accentColor} 70%, transparent 100%)`,
          boxShadow: `0 0 18px ${activeFestival.accentColor}`,
        }}
      />

      {/* Soft festive corner atmosphere glows */}
      <div
        className="absolute -left-20 -top-20 h-64 w-64 rounded-full opacity-25 blur-3xl dark:opacity-20"
        style={{ backgroundColor: PALETTES[effect][0] }}
      />
      <div
        className="absolute -right-20 top-10 h-72 w-72 rounded-full opacity-25 blur-3xl dark:opacity-20"
        style={{ backgroundColor: PALETTES[effect][1] || activeFestival.accentColor }}
      />

      {/* Special focal crescent & lantern for Eid */}
      {effect === 'crescent' && (
        <div
          className="pg-festival-float-gentle absolute right-6 top-14 sm:right-12"
          style={{ filter: 'drop-shadow(0 0 14px rgba(251,191,36,0.75))' }}
        >
          <svg width="56" height="56" viewBox="0 0 36 36" fill="none">
            <path
              d="M25.5 23.4A11.2 11.2 0 0 1 13.6 6.2a11.4 11.4 0 1 0 14.7 15.6 11 11 0 0 1-2.8 1.6Z"
              fill="#FBBF24"
            />
            <path d="M27 8L28 11L31 12L28 13L27 16L26 13L23 12L26 11L27 8Z" fill="#FEF08A" />
          </svg>
        </div>
      )}

      {/* Initial 4.5s attention-grabbing confetti / festival burst */}
      {showBurst &&
        burstNodes.map((piece) => (
          <span
            key={`burst-${burstKey}-${piece.id}`}
            className="pg-festival-burst-fall absolute top-0"
            style={{
              left: `${piece.leftPct}%`,
              animationDelay: `${piece.delaySec}s`,
              animationDuration: `${piece.durationSec}s`,
            }}
          >
            {piece.shape === 'star' ? (
              <svg
                width={piece.sizePx + 4}
                height={piece.sizePx + 4}
                viewBox="0 0 24 24"
                fill="none"
                style={{ filter: `drop-shadow(0 0 6px ${piece.color})` }}
              >
                <path d="M12 1L14.5 9.5L23 12L14.5 14.5L12 23L9.5 14.5L1 12L9.5 9.5L12 1Z" fill={piece.color} />
              </svg>
            ) : piece.shape === 'circle' ? (
              <span
                className="block rounded-full"
                style={{
                  width: piece.sizePx,
                  height: piece.sizePx,
                  backgroundColor: piece.color,
                  boxShadow: `0 0 8px ${piece.color}`,
                }}
              />
            ) : (
              <span
                className="block rounded-sm"
                style={{
                  width: piece.sizePx * 0.55,
                  height: piece.sizePx * 1.25,
                  backgroundColor: piece.color,
                  boxShadow: `0 0 6px ${piece.color}AA`,
                }}
              />
            )}
          </span>
        ))}

      {/* Continuous colorful ambient festival motion graphics */}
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
          {renderContinuousGraphic(effect, spec)}
        </span>
      ))}
    </div>
  );
}
