import type { GameMode, GameType, MatchStatus } from '../../contracts/api';

type BadgeTone = 'neutral' | 'cyan' | 'amber' | 'emerald' | 'rose';

const TONE_CLASSES: Record<BadgeTone, string> = {
  neutral: 'bg-slate-800/90 text-slate-300 border-slate-700',
  cyan: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/35',
  amber: 'bg-amber-500/15 text-amber-300 border-amber-500/35',
  emerald: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35',
  rose: 'bg-rose-500/15 text-rose-300 border-rose-500/35',
};

const MATCH_STATUS_TONE: Record<MatchStatus, BadgeTone> = {
  CREATED: 'neutral',
  LOBBY: 'cyan',
  IN_PROGRESS: 'emerald',
  PAUSED: 'amber',
  INTERRUPTED: 'rose',
  COMPLETED: 'neutral',
  CANCELLED: 'rose',
};

export interface StatusBadgeProps {
  readonly label: string;
  readonly tone?: BadgeTone;
  readonly status?: MatchStatus;
  readonly pulse?: boolean;
}

export function StatusBadge({ label, tone, status, pulse = false }: StatusBadgeProps) {
  const resolvedTone = tone ?? (status ? MATCH_STATUS_TONE[status] : 'neutral');

  return (
    <span
      className={[
        'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider',
        TONE_CLASSES[resolvedTone],
      ].join(' ')}
    >
      {pulse ? (
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current animate-pulse" />
      ) : null}
      <span>{label}</span>
    </span>
  );
}

export function MatchTypeBadge({ gameType, mode }: { readonly gameType: GameType; readonly mode: GameMode }) {
  return (
    <div className="inline-flex items-center gap-1.5">
      <StatusBadge
        label={gameType === 'TUG_OF_WAR' ? 'Tug of War' : 'Live Quiz'}
        tone={gameType === 'TUG_OF_WAR' ? 'amber' : 'cyan'}
      />
      <StatusBadge label={mode === 'COMPETITION' ? 'Official' : 'Custom'} tone="neutral" />
    </div>
  );
}
