import { useId } from 'react';

export interface PgMantraaLogoProps {
  variant?: 'full' | 'icon-only';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  showTagline?: boolean;
  className?: string;
}

const SIZE_CLASSES = {
  sm: { icon: 'h-7 w-[34px]', wordmark: 'text-base', tagline: 'text-[8px]' },
  md: { icon: 'h-8 w-[40px]', wordmark: 'text-xl', tagline: 'text-[9px]' },
  lg: { icon: 'h-11 w-[54px]', wordmark: 'text-2xl sm:text-3xl', tagline: 'text-[10px]' },
  xl: { icon: 'h-14 w-[70px]', wordmark: 'text-3xl sm:text-4xl', tagline: 'text-[11px]' },
} as const;

/**
 * Updated PGMantra M-building geometric vector emblem + adaptive light/dark wordmark.
 * Mirrors the uploaded emerald-and-navy M hostel silhouette with upper skylight and glowing doorway.
 */
export function PgMantraaLogo({
  variant = 'full',
  size = 'md',
  showTagline = false,
  className = '',
}: PgMantraaLogoProps) {
  const uid = `pg-mantra-${useId().replace(/:/g, '')}`;
  const sizeClasses = SIZE_CLASSES[size];

  const iconSvg = (
    <svg
      viewBox="0 0 64 46"
      className={`${sizeClasses.icon} shrink-0 drop-shadow-[0_2px_8px_rgba(16,185,129,0.22)]`}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id={`${uid}-roof`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#00E58F" />
          <stop offset="0.55" stopColor="#10B981" />
          <stop offset="1" stopColor="#047857" />
        </linearGradient>
        <linearGradient id={`${uid}-body`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#10B981" />
          <stop offset="0.5" stopColor="#00D98B" />
          <stop offset="1" stopColor="#059669" />
        </linearGradient>
        <linearGradient id={`${uid}-depth`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#065F46" />
          <stop offset="1" stopColor="#08242B" />
        </linearGradient>
      </defs>

      {/* Upper angled roof block behind M valley */}
      <path d="M29 18 L29 7.5 L41.5 1.5 L41.5 22 Z" fill={`url(#${uid}-roof)`} />
      <path d="M31.5 17 L31.5 8.8 L39.5 4.8 L39.5 19 Z" fill="#0B1628" />
      <g fill="#F8FAFC">
        <polygon points="33.1,10.0 35.1,9.0 35.1,11.8 33.1,12.8" />
        <polygon points="36.0,8.5 38.0,7.5 38.0,10.3 36.0,11.3" />
        <polygon points="33.1,13.9 35.1,12.9 35.1,15.6 33.1,16.6" />
        <polygon points="36.0,12.4 38.0,11.4 38.0,14.1 36.0,15.1" />
      </g>

      {/* Main M-shaped hostel building silhouette with subtle ground flares */}
      <path
        d="M2 43 L9 40.5 L9 20.5 L20.5 13 L32 20.5 L43.5 13 L55 20.5 L55 40.5 L62 43 Z"
        fill={`url(#${uid}-body)`}
      />

      {/* Inner depth planes around M legs for subtle 3D volume */}
      <path d="M20.5 13 L25.5 23 L25.5 43 L20.5 43 Z" fill={`url(#${uid}-depth)`} opacity="0.48" />
      <path d="M43.5 13 L38.5 23 L38.5 43 L43.5 43 Z" fill={`url(#${uid}-depth)`} opacity="0.32" />

      {/* Left wing deep-navy angled window frame + 2x2 panes */}
      <polygon points="12.2,23.2 21.8,19.4 21.8,37.8 12.2,39.5" fill="#0B1628" />
      <g fill="#F8FAFC">
        <polygon points="14.2,24.6 16.5,23.7 16.5,28.5 14.2,29.1" />
        <polygon points="17.6,23.3 19.9,22.4 19.9,27.4 17.6,28.0" />
        <polygon points="14.2,30.5 16.5,29.9 16.5,35.1 14.2,35.6" />
        <polygon points="17.6,29.5 19.9,28.8 19.9,34.2 17.6,34.8" />
      </g>

      {/* Right wing deep-navy angled window frame + 2x2 panes */}
      <polygon points="42.2,19.4 51.8,23.2 51.8,39.5 42.2,37.8" fill="#0B1628" />
      <g fill="#F8FAFC">
        <polygon points="44.1,22.4 46.4,23.3 46.4,28.0 44.1,27.4" />
        <polygon points="47.5,23.7 49.8,24.6 49.8,29.1 47.5,28.5" />
        <polygon points="44.1,28.8 46.4,29.5 46.4,34.8 44.1,34.2" />
        <polygon points="47.5,29.9 49.8,30.5 49.8,35.6 47.5,35.1" />
      </g>

      {/* Center M valley portal & bright open doorway */}
      <polygon points="24.5,43 24.5,23.5 32,28.2 39.5,23.5 39.5,43" fill="#0B1628" />
      <rect x="29.0" y="31.0" width="5.2" height="12.0" rx="0.4" fill="#F8FAFC" />
      <polygon points="34.2,31.0 36.2,32.2 36.2,43 34.2,43" fill="#10B981" opacity="0.55" />
    </svg>
  );

  if (variant === 'icon-only') {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center ${className}`}
        role="img"
        aria-label="PGMantra"
      >
        {iconSvg}
      </span>
    );
  }

  if (showTagline) {
    return (
      <span className={`inline-flex shrink-0 flex-col items-center ${className}`}>
        <span className="inline-flex items-center gap-2 whitespace-nowrap">
          {iconSvg}
          <span className={`font-display font-extrabold tracking-tight ${sizeClasses.wordmark}`}>
            <span className="text-[#0B1628] dark:text-white">PG</span>
            <span className="bg-gradient-to-r from-[#059669] to-[#10B981] bg-clip-text text-transparent dark:from-[#10B981] dark:to-[#34D399]">
              Mantra
            </span>
          </span>
        </span>
        <span className={`mt-1 flex items-center gap-2 font-semibold uppercase tracking-[0.22em] text-[#0B1628]/80 dark:text-slate-300/85 ${sizeClasses.tagline}`}>
          <span className="h-[1.5px] w-6 rounded-full bg-gradient-to-r from-transparent to-[#10B981]" />
          <span>Smart Hostel Management</span>
          <span className="h-[1.5px] w-6 rounded-full bg-gradient-to-l from-transparent to-[#10B981]" />
        </span>
      </span>
    );
  }

  return (
    <span className={`inline-flex shrink-0 items-center gap-2 whitespace-nowrap ${className}`}>
      {iconSvg}
      <span className={`font-display font-extrabold tracking-tight ${sizeClasses.wordmark}`}>
        <span className="text-[#0B1628] dark:text-white">PG</span>
        <span className="bg-gradient-to-r from-[#059669] to-[#10B981] bg-clip-text text-transparent dark:from-[#10B981] dark:to-[#34D399]">
          Mantra
        </span>
      </span>
    </span>
  );
}

export const PgMantraLogo = PgMantraaLogo;
