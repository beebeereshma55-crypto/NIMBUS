import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'amber';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  readonly loading?: boolean;
  readonly leftIcon?: ReactNode;
  readonly fullWidth?: boolean;
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-cyan-400 text-slate-950 font-semibold hover:bg-cyan-300 active:bg-cyan-500 shadow-[0_0_24px_-6px_rgba(34,211,238,0.55)] border border-cyan-300/60',
  amber:
    'bg-amber-400 text-slate-950 font-semibold hover:bg-amber-300 active:bg-amber-500 shadow-[0_0_24px_-6px_rgba(245,158,11,0.5)] border border-amber-300/60',
  secondary:
    'bg-arena-elevated text-slate-100 font-medium hover:bg-slate-800 active:bg-slate-900 border border-slate-700/80',
  ghost:
    'bg-transparent text-slate-300 font-medium hover:text-white hover:bg-white/5 border border-transparent',
  danger:
    'bg-rose-500/15 text-rose-200 font-semibold hover:bg-rose-500/25 active:bg-rose-500/30 border border-rose-500/40',
};

const SIZE_CLASSES: Record<ButtonSize, string> = {
  sm: 'min-h-9 px-3 text-xs rounded-lg gap-1.5',
  md: 'min-h-11 px-4 text-sm rounded-xl gap-2',
  lg: 'min-h-12 px-5 text-base rounded-xl gap-2.5',
};

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  leftIcon,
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
        'inline-flex items-center justify-center transition-all duration-200 ease-out select-none cursor-pointer hover:-translate-y-0.5 active:translate-y-0 active:scale-[.985] focus-visible:ring-2 focus-visible:ring-cyan-300/70 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950',
        'disabled:opacity-50 disabled:cursor-not-allowed disabled:shadow-none',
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
          className="h-4 w-4 rounded-full border-2 border-current border-t-transparent animate-spin"
        />
      ) : (
        leftIcon
      )}
      <span>{children}</span>
    </button>
  );
}
