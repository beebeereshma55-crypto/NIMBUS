export interface LoadingIndicatorProps {
  readonly label?: string;
  readonly size?: 'sm' | 'md' | 'lg';
  readonly centered?: boolean;
}

const SPINNER_SIZE: Record<NonNullable<LoadingIndicatorProps['size']>, string> = {
  sm: 'h-4 w-4 border-2',
  md: 'h-6 w-6 border-2',
  lg: 'h-9 w-9 border-[3px]',
};

export function LoadingIndicator({
  label = 'Loading…',
  size = 'md',
  centered = false,
}: LoadingIndicatorProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={[
        'inline-flex items-center gap-2.5 text-sm text-slate-300',
        centered ? 'w-full justify-center py-8' : '',
      ].join(' ')}
    >
      <span
        aria-hidden="true"
        className={[
          'rounded-full border-cyan-400 border-t-transparent animate-spin shrink-0',
          SPINNER_SIZE[size],
        ].join(' ')}
      />
      <span>{label}</span>
    </div>
  );
}
