import { useContext, useRef } from 'react';
import { LanguageContext } from '../../context/LanguageContext';
import { ToastContext } from '../../context/ToastContext';

export interface PgMantraaLogoProps {
  variant?: 'full' | 'icon-only';
  size?: 'sm' | 'md' | 'lg' | 'xl';
  shape?: 'auto' | 'circle' | 'square';
  showTagline?: boolean;
  className?: string;
}

const FULL_HEIGHT_CLASSES = {
  sm: 'h-9 w-auto',
  md: 'h-11 w-auto',
  lg: 'h-16 w-auto',
  xl: 'h-24 w-auto',
} as const;

const EMBLEM_SIZE_CLASSES = {
  sm: 'h-7 w-7',
  md: 'h-9 w-9',
  lg: 'h-12 w-12',
  xl: 'h-20 w-20',
} as const;

const BADGE_SIZE_CLASSES = {
  sm: 'h-9 w-9',
  md: 'h-11 w-11',
  lg: 'h-20 w-20',
  xl: 'h-28 w-28',
} as const;

/**
 * Official PGMantra logo component rendering Light & Dark mode lockup assets,
 * including a subtle 5-click "Paper Register" nod that briefly tints the canvas
 * for 3 seconds and shows a bilingual toast.
 */
export function PgMantraaLogo({
  variant = 'full',
  size = 'md',
  shape = 'auto',
  className = '',
}: PgMantraaLogoProps) {
  const { showToast } = useContext(ToastContext);
  const { language } = useContext(LanguageContext);
  const clickTimestampsRef = useRef<number[]>([]);
  const revertTimerRef = useRef<number | null>(null);

  let lightSrc = '/images/brand/logo-light.webp';
  let darkSrc = '/images/brand/logo-dark.webp';
  let sizeClass: string = FULL_HEIGHT_CLASSES[size];

  if (shape === 'circle') {
    lightSrc = '/images/brand/logo-light-circle.webp';
    darkSrc = '/images/brand/logo-dark-circle.webp';
    sizeClass = BADGE_SIZE_CLASSES[size];
  } else if (shape === 'square') {
    lightSrc = '/images/brand/logo-light-square.webp';
    darkSrc = '/images/brand/logo-dark-square.webp';
    sizeClass = BADGE_SIZE_CLASSES[size];
  } else if (variant === 'icon-only') {
    lightSrc = '/images/brand/emblem-light.webp';
    darkSrc = '/images/brand/emblem-dark.webp';
    sizeClass = EMBLEM_SIZE_CLASSES[size];
  }

  const shapeRadius =
    shape === 'circle' ? 'rounded-full' : shape === 'square' ? 'rounded-2xl shadow-sm' : '';

  const handleLogoTap = () => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const now = Date.now();
    const recent = clickTimestampsRef.current.filter((t) => now - t <= 2500);
    recent.push(now);
    clickTimestampsRef.current = recent;

    if (recent.length >= 5) {
      clickTimestampsRef.current = [];
      document.documentElement.classList.add('pg-ledger-paper-nod');
      if (revertTimerRef.current !== null) {
        window.clearTimeout(revertTimerRef.current);
      }
      revertTimerRef.current = window.setTimeout(() => {
        document.documentElement.classList.remove('pg-ledger-paper-nod');
        revertTimerRef.current = null;
      }, 3000);
      showToast(
        language === 'te'
          ? 'కాగితపు రిజిస్టర్‌ను వదిలేసినందుకు సంతోషంగా ఉంది.'
          : 'Glad we left the paper register behind.',
        'info'
      );
    }
  };

  return (
    <span
      onClick={handleLogoTap}
      className={`inline-flex shrink-0 items-center justify-center ${className}`}
    >
      <img
        src={lightSrc}
        alt="PGMantra"
        className={`${sizeClass} ${shapeRadius} block object-contain select-none dark:hidden`}
        draggable={false}
      />
      <img
        src={darkSrc}
        alt="PGMantra"
        className={`${sizeClass} ${shapeRadius} hidden object-contain select-none dark:block`}
        draggable={false}
      />
    </span>
  );
}

export const PgMantraLogo = PgMantraaLogo;
