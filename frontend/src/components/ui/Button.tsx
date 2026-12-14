import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'amber' | 'emerald';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly loading?: boolean;
  readonly leftIcon?: ReactNode;
  readonly rightIcon?: ReactNode;
  readonly fullWidth?: boolean;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-cyan-400 text-slate-950 font-semibold hover:bg-cyan-300 active:bg-cyan-500 surface-bevel-btn border border-cyan-200/50',
  amber:
    'bg-amber-400 text-slate-950 font-semibold hover:bg-amber-300 active:bg-amber-500 surface-bevel-amber border border-amber-200/50',
  emerald:
    'bg-emerald-400 text-slate-950 font-semibold hover:bg-emerald-300 active:bg-emerald-500 border border-emerald-200/50',
  secondary:
    'bg-arena-elevated/95 text-slate-100 font-medium hover:bg-slate-800 active:bg-slate-900 border border-slate-700/80 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]',
  ghost:
    'bg-transparent text-slate-300 font-medium hover:text-white hover:bg-white/[0.06] border border-transparent',
  danger:
    'bg-rose-500/15 text-rose-200 font-semibold hover:bg-rose-500/25 active:bg-rose-500/30 border border-rose-500/40',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-10 px-3.5 text-xs rounded-lg gap-1.5',
  md: 'min-h-11 px-4.5 text-sm rounded-xl gap-2',
  lg: 'min-h-12 px-6 text-sm sm:text-base rounded-xl gap-2.5',
};

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  leftIcon,
  rightIcon,
  fullWidth = false,
  disabled,
  className = '',
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  const isDisabled = Boolean(disabled || loading);

  return (
    <button
      type={type}
      disabled={isDisabled}
      aria-busy={loading || undefined}
      className={[
        'inline-flex items-center justify-center whitespace-nowrap shrink-0 transition-all duration-150 ease-out select-none cursor-pointer',
        'hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.985]',
        'disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-none disabled:hover:translate-y-0',
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        fullWidth ? 'w-full' : '',
        className,
      ].join(' ')}
      {...rest}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className="h-4 w-4 shrink-0 rounded-full border-2 border-current border-t-transparent animate-spin"
        />
      ) : (
        leftIcon
      )}
      <span>{children}</span>
      {!loading ? rightIcon : null}
    </button>
  );
}
