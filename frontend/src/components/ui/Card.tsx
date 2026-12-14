import type { ReactNode } from 'react';

export interface CardProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly headerAction?: ReactNode;
  readonly highlight?: 'none' | 'cyan' | 'amber' | 'emerald' | 'violet';
  readonly className?: string;
  readonly children: ReactNode;
}

const HIGHLIGHT_BORDER: Record<NonNullable<CardProps['highlight']>, string> = {
  none: 'border-slate-700/40',
  cyan: 'border-cyan-400/35',
  amber: 'border-amber-400/35',
  emerald: 'border-emerald-400/35',
  violet: 'border-violet-400/35',
};

export function Card({
  title,
  subtitle,
  headerAction,
  highlight = 'none',
  className = '',
  children,
}: CardProps) {
  return (
    <section
      className={[
        'surface-panel rounded-2xl p-5 sm:p-6',
        HIGHLIGHT_BORDER[highlight],
        className,
      ].join(' ')}
    >
      {title || subtitle || headerAction ? (
        <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {title ? (
              <h2 className="font-display text-lg font-bold tracking-tight text-white">
                {title}
              </h2>
            ) : null}
            {subtitle ? <p className="mt-1 text-xs sm:text-sm text-slate-400">{subtitle}</p> : null}
          </div>
          {headerAction ? <div className="shrink-0">{headerAction}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}
