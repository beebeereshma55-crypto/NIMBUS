export type ConnectionHealthState =
  | 'READY'
  | 'CONNECTING'
  | 'CONNECTED'
  | 'RECONNECTING'
  | 'OFFLINE'
  | 'ERROR';

export interface ConnectionStatusProps {
  readonly state: ConnectionHealthState;
  readonly detail?: string;
}

const STATE_CONFIG: Record<
  ConnectionHealthState,
  { readonly dotClass: string; readonly textClass: string; readonly defaultLabel: string }
> = {
  READY: {
    dotClass: 'bg-slate-400',
    textClass: 'text-slate-300 border-slate-700/80 bg-slate-900/80',
    defaultLabel: 'Standby',
  },
  CONNECTING: {
    dotClass: 'bg-cyan-400 animate-pulse',
    textClass: 'text-cyan-200 border-cyan-500/35 bg-cyan-500/10',
    defaultLabel: 'Connecting',
  },
  CONNECTED: {
    dotClass: 'bg-emerald-400',
    textClass: 'text-emerald-200 border-emerald-500/35 bg-emerald-500/10',
    defaultLabel: 'Live Connected',
  },
  RECONNECTING: {
    dotClass: 'bg-amber-400 animate-pulse',
    textClass: 'text-amber-200 border-amber-500/35 bg-amber-500/10',
    defaultLabel: 'Reconnecting',
  },
  OFFLINE: {
    dotClass: 'bg-rose-400',
    textClass: 'text-rose-200 border-rose-500/35 bg-rose-500/10',
    defaultLabel: 'Offline',
  },
  ERROR: {
    dotClass: 'bg-rose-400',
    textClass: 'text-rose-200 border-rose-500/35 bg-rose-500/10',
    defaultLabel: 'Disconnected',
  },
};

export function ConnectionStatus({ state, detail }: ConnectionStatusProps) {
  const cfg = STATE_CONFIG[state];

  return (
    <div
      role="status"
      aria-live="polite"
      className={[
        'inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium',
        cfg.textClass,
      ].join(' ')}
    >
      <span aria-hidden="true" className={`h-2 w-2 rounded-full ${cfg.dotClass}`} />
      <span>{detail ?? cfg.defaultLabel}</span>
    </div>
  );
}
