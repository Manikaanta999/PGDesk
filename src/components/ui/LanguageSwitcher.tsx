import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Globe } from 'lucide-react';
import { useLanguage } from '../../context/LanguageContext';

interface LanguageSwitcherProps {
  compact?: boolean;
  variant?: 'dropdown' | 'segmented';
  className?: string;
}

export function LanguageSwitcher({
  compact = false,
  variant = 'dropdown',
  className = '',
}: LanguageSwitcherProps) {
  const { language, setLanguage } = useLanguage();
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (variant === 'segmented') {
    return (
      <div
        role="group"
        aria-label="Language selector"
        className={`inline-flex shrink-0 items-center rounded-xl border border-slate-200 bg-slate-100/90 p-0.5 dark:border-slate-700 dark:bg-slate-800 ${className}`}
      >
        <button
          type="button"
          onClick={() => setLanguage('en')}
          aria-pressed={language === 'en'}
          className={`rounded-lg font-medium whitespace-nowrap transition-colors ${
            compact ? 'px-2 py-1 text-xs' : 'px-2.5 py-1.5 text-xs sm:text-sm'
          } ${
            language === 'en'
              ? 'bg-white text-[#065F46] shadow-2xs dark:bg-slate-900 dark:text-emerald-400'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
          }`}
        >
          {compact ? 'EN' : 'English'}
        </button>
        <button
          type="button"
          onClick={() => setLanguage('te')}
          aria-pressed={language === 'te'}
          className={`rounded-lg font-medium whitespace-nowrap transition-colors ${
            compact ? 'px-2 py-1 text-xs' : 'px-2.5 py-1.5 text-xs sm:text-sm'
          } ${
            language === 'te'
              ? 'bg-white text-[#065F46] shadow-2xs dark:bg-slate-900 dark:text-emerald-400'
              : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
          }`}
        >
          తెలుగు
        </button>
      </div>
    );
  }

  return (
    <div ref={containerRef} className={`relative inline-flex shrink-0 ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-label="Language selector"
        aria-expanded={open}
        aria-haspopup="menu"
        className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-slate-200/90 bg-white/90 font-semibold text-slate-800 shadow-2xs transition-colors hover:border-emerald-500/40 hover:text-[#065F46] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-white/20 dark:bg-slate-900 dark:text-slate-100 dark:hover:border-emerald-400/60 dark:hover:text-emerald-300 ${
          compact ? 'min-h-[44px] px-2 py-1 text-xs sm:min-h-[36px] sm:px-2.5' : 'min-h-[44px] px-3 py-1.5 text-xs sm:text-sm'
        }`}
      >
        <Globe className="h-3.5 w-3.5 shrink-0 text-[#065F46] dark:text-emerald-400" aria-hidden="true" />
        <span className="font-mono text-slate-900 sm:hidden dark:text-white">{language === 'te' ? 'తె' : 'EN'}</span>
        <span className="hidden font-mono text-slate-900 sm:inline dark:text-white">{language === 'te' ? 'తెలుగు' : 'EN'}</span>
        <span aria-hidden="true" className="text-slate-400 dark:text-slate-500">
          /
        </span>
        <span className="text-slate-700 sm:hidden dark:text-slate-200">
          {language === 'te' ? 'EN' : 'తె'}
        </span>
        <span className="hidden text-slate-700 sm:inline dark:text-slate-200">
          {language === 'te' ? 'EN' : 'తెలుగు'}
        </span>
        <ChevronDown className={`${compact ? 'hidden sm:block ' : ''}h-3 w-3 shrink-0 text-slate-400`} aria-hidden="true" />
      </button>

      {open && (
        <div
          role="menu"
          aria-label="Choose heading language"
          className="absolute right-0 top-full z-50 mt-2 w-40 rounded-xl border border-slate-200/90 bg-white/95 p-1.5 shadow-[0_12px_24px_-4px_rgba(6,95,70,0.14)] backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/95"
        >
          <button
            type="button"
            role="menuitemradio"
            aria-checked={language === 'en'}
            onClick={() => {
              setLanguage('en');
              setOpen(false);
            }}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
              language === 'en'
                ? 'bg-emerald-50 font-semibold text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <span>English (EN)</span>
            {language === 'en' && <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />}
          </button>
          <button
            type="button"
            role="menuitemradio"
            aria-checked={language === 'te'}
            onClick={() => {
              setLanguage('te');
              setOpen(false);
            }}
            className={`mt-0.5 flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-medium transition-colors ${
              language === 'te'
                ? 'bg-emerald-50 font-semibold text-[#065F46] dark:bg-emerald-950/60 dark:text-emerald-300'
                : 'text-slate-700 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <span>తెలుగు (తె)</span>
            {language === 'te' && <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />}
          </button>
        </div>
      )}
    </div>
  );
}
