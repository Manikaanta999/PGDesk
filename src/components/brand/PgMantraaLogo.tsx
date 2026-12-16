import { useId } from 'react';

export interface PgMantraaLogoProps {
  variant?: 'full' | 'icon-only';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const SIZE_CLASSES = {
  sm: { icon: 'h-6 w-[27px]', wordmark: 'text-base' },
  md: { icon: 'h-8 w-[35px]', wordmark: 'text-xl' },
  lg: { icon: 'h-10 w-[44px]', wordmark: 'text-3xl' },
} as const;

export function PgMantraaLogo({
  variant = 'full',
  size = 'md',
  className = '',
}: PgMantraaLogoProps) {
  const gradientId = `pg-mantra-${useId().replace(/:/g, '')}`;
  const sizeClasses = SIZE_CLASSES[size];

  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap ${className}`}
      role={variant === 'icon-only' ? 'img' : undefined}
      aria-label={variant === 'icon-only' ? 'PGMantra' : undefined}
    >
      <svg
        viewBox="0 0 48 44"
        className={`${sizeClasses.icon} shrink-0`}
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <linearGradient id={`${gradientId}-left`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#10B981" />
            <stop offset="1" stopColor="#059669" />
          </linearGradient>
          <linearGradient id={`${gradientId}-right`} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#10B981" />
            <stop offset="1" stopColor="#059669" />
          </linearGradient>
        </defs>

        <path d="M16 18V8.5L24 3.5L32 8.5V27L24 31.5L16 27Z" fill="#047857" />
        <path d="M2 41V20L14 12L24 18.5V41H2Z" fill={`url(#${gradientId}-left)`} />
        <path d="M2 20L14 12V34L2 41Z" fill="#059669" />
        <path d="M24 18.5L34 12L46 20V41H24Z" fill={`url(#${gradientId}-right)`} />
        <path d="M34 12L46 20V41L34 34Z" fill="#059669" />

        <g fill="#F8FAFC">
          <rect x="4.3" y="24.1" width="3.5" height="4.5" rx="0.35" />
          <rect x="9.1" y="21.4" width="3.5" height="4.5" rx="0.35" />
          <rect x="4.3" y="30.3" width="3.5" height="4.5" rx="0.35" />
          <rect x="9.1" y="27.6" width="3.5" height="4.5" rx="0.35" />
          <rect x="35.4" y="21.4" width="3.5" height="4.5" rx="0.35" />
          <rect x="40.2" y="24.1" width="3.5" height="4.5" rx="0.35" />
          <rect x="35.4" y="27.6" width="3.5" height="4.5" rx="0.35" />
          <rect x="40.2" y="30.3" width="3.5" height="4.5" rx="0.35" />
          <rect x="19.1" y="10.1" width="3.5" height="4" rx="0.35" />
          <rect x="24.4" y="10.1" width="3.5" height="4" rx="0.35" />
          <rect x="19.1" y="15.3" width="3.5" height="4" rx="0.35" />
        </g>
        <rect x="24.4" y="15.3" width="3.5" height="4" rx="0.35" fill="#F59E0B" />
      </svg>

      {variant === 'full' && (
        <span className={`font-display font-extrabold tracking-tight ${sizeClasses.wordmark}`}>
          <span className="text-slate-900 dark:text-white">PG</span>
          <span className="text-emerald-600 dark:text-emerald-400">Mantra</span>
        </span>
      )}
    </span>
  );
}

export const PgMantraLogo = PgMantraaLogo;
