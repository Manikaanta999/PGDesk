import { useMemo } from 'react';
import { useAuth } from '../../context/AuthContext';

interface FlakeSpec {
  id: number;
  leftPct: number;
  sizePx: number;
  delaySec: number;
  durationSec: number;
  opacity: number;
}

const FLAKES: readonly FlakeSpec[] = Array.from({ length: 18 }, (_, i) => ({
  id: i,
  leftPct: ((i * 37 + 11) % 96) + 2,
  sizePx: 3 + (i % 4),
  delaySec: -((i * 1.37) % 14),
  durationSec: 11 + (i % 7) * 1.6,
  opacity: 0.18 + ((i % 4) * 0.06),
}));

export function WinterSnowOverlay() {
  const { snowEnabled } = useAuth();

  const flakes = useMemo(() => FLAKES, []);

  if (!snowEnabled) return null;

  return (
    <div
      aria-hidden="true"
      data-testid="winter-snow-overlay"
      className="pg-snow-container pointer-events-none fixed inset-0 z-40 overflow-hidden select-none"
    >
      {flakes.map((flake) => (
        <span
          key={flake.id}
          className="pg-snowflake"
          style={{
            left: `${flake.leftPct}%`,
            width: `${flake.sizePx}px`,
            height: `${flake.sizePx}px`,
            opacity: flake.opacity,
            animationDelay: `${flake.delaySec}s`,
            animationDuration: `${flake.durationSec}s`,
          }}
        />
      ))}
    </div>
  );
}
