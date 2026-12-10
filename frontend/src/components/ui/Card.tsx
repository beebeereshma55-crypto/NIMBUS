import type { ReactNode } from 'react';

export interface CardProps {
  readonly title?: string;
  readonly subtitle?: string;
  readonly headerAction?: ReactNode;
  readonly highlight?: 'none' | 'cyan' | 'amber' | 'emerald';
  readonly className?: string;
  readonly children: ReactNode;
}

const HIGHLIGHT_BORDER: Record<NonNullable<CardProps['highlight']>, string> = {
  none: 'border-slate-800/90',
  cyan: 'border-cyan-500/35 shadow-[0_0_32px_-16px_rgba(34,211,238,0.45)]',
  amber: 'border-amber-500/35 shadow-[0_0_32px_-16px_rgba(245,158,11,0.4)]',
  emerald: 'border-emerald-500/35 shadow-[0_0_32px_-16px_rgba(16,185,129,0.4)]',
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
        'rounded-2xl bg-arena-surface/90 backdrop-blur-sm border p-5 sm:p-6',
        HIGHLIGHT_BORDER[highlight],
        className,
      ].join(' ')}
    >
      {title || subtitle || headerAction ? (
        <header className="mb-4 flex items-start justify-between gap-3">
          <div>
            {title ? (
              <h2 className="text-base sm:text-lg font-semibold tracking-tight text-slate-100">
                {title}
              </h2>
            ) : null}
            {subtitle ? <p className="mt-0.5 text-xs sm:text-sm text-slate-400">{subtitle}</p> : null}
          </div>
          {headerAction ? <div className="shrink-0">{headerAction}</div> : null}
        </header>
      ) : null}
      {children}
    </section>
  );
}
