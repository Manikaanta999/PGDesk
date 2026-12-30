import React from 'react';
import { Link } from 'react-router-dom';

export type StatTone = 'default' | 'blue' | 'emerald' | 'amber' | 'rose' | 'cyan';

interface StatCardProps {
  label: string;
  value: React.ReactNode;
  subtitle?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: StatTone;
  to?: string;
  onClick?: () => void;
  active?: boolean;
  className?: string;
}

const ICON_BG: Record<StatTone, string> = {
  default: 'bg-slate-100 text-slate-700 dark:bg-slate-800/80 dark:text-slate-200',
  blue: 'bg-[#087BFA]/12 text-[#087BFA] dark:bg-[#087BFA]/20 dark:text-[#60A5FA]',
  cyan: 'bg-[#00D9E8]/14 text-cyan-700 dark:bg-[#00D9E8]/18 dark:text-[#00D9E8]',
  emerald: 'bg-emerald-500/12 text-emerald-700 dark:bg-emerald-500/18 dark:text-emerald-300',
  amber: 'bg-amber-500/14 text-amber-700 dark:bg-amber-500/18 dark:text-amber-300',
  rose: 'bg-red-500/12 text-red-600 dark:bg-red-500/18 dark:text-red-300',
};

const ACTIVE_RING: Record<StatTone, string> = {
  default: 'border-[#087BFA] ring-2 ring-[#087BFA]/20',
  blue: 'border-[#087BFA] ring-2 ring-[#087BFA]/25',
  cyan: 'border-[#00D9E8] ring-2 ring-[#00D9E8]/25',
  emerald: 'border-emerald-500 ring-2 ring-emerald-500/20',
  amber: 'border-amber-500 ring-2 ring-amber-500/20',
  rose: 'border-red-500 ring-2 ring-red-500/20',
};

export function StatCard({
  label,
  value,
  subtitle,
  icon,
  tone = 'default',
  to,
  onClick,
  active = false,
  className = '',
}: StatCardProps) {
  const interactive = Boolean(to || onClick);
  const baseClass = `pg-card-static flex flex-col justify-between p-4 text-left ${
    interactive
      ? 'cursor-pointer transition-all hover:border-[#087BFA]/45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#087BFA]'
      : ''
  } ${active ? ACTIVE_RING[tone] : ''} ${className}`;

  const inner = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs font-medium text-slate-500 dark:text-slate-400">{label}</span>
        {icon && (
          <span
            aria-hidden="true"
            className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${ICON_BG[tone]}`}
          >
            {icon}
          </span>
        )}
      </div>
      <div className="mt-2 font-mono text-xl font-bold tabular-nums tracking-tight text-slate-900 sm:text-2xl dark:text-white">
        {value}
      </div>
      {subtitle && <div className="mt-1 text-xs text-slate-500 dark:text-slate-400">{subtitle}</div>}
    </>
  );

  if (to) {
    return (
      <Link to={to} className={baseClass}>
        {inner}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={`w-full ${baseClass}`}>
        {inner}
      </button>
    );
  }
  return <div className={baseClass}>{inner}</div>;
}
