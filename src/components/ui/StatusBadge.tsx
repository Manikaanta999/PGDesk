import React from 'react';

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral';

interface StatusBadgeProps {
  tone?: StatusTone;
  children: React.ReactNode;
  className?: string;
}

const TONE_CLASSES: Record<StatusTone, string> = {
  success:
    'border-emerald-500/30 bg-emerald-50 text-emerald-800 dark:border-emerald-500/35 dark:bg-emerald-500/12 dark:text-emerald-300',
  warning:
    'border-amber-500/35 bg-amber-50 text-amber-800 dark:border-amber-500/35 dark:bg-amber-500/12 dark:text-amber-300',
  danger:
    'border-red-500/30 bg-red-50 text-red-700 dark:border-red-500/35 dark:bg-red-500/12 dark:text-red-300',
  info:
    'border-emerald-500/30 bg-emerald-50 text-[#065F46] dark:border-emerald-500/35 dark:bg-emerald-950/50 dark:text-emerald-300',
  neutral:
    'border-slate-200 bg-slate-100/80 text-slate-700 dark:border-slate-700/70 dark:bg-slate-800/70 dark:text-slate-300',
};

export function StatusBadge({ tone = 'neutral', children, className = '' }: StatusBadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold whitespace-nowrap ${TONE_CLASSES[tone]} ${className}`}
    >
      {children}
    </span>
  );
}
