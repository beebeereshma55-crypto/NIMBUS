import type { GameMode, GameType, MatchStatus } from '../../contracts/api';

type BadgeTone = 'neutral' | 'cyan' | 'amber' | 'emerald' | 'rose' | 'violet';

const TONE_TEXT: Record<BadgeTone, string> = {
  neutral: 'text-slate-300',
  cyan: 'text-cyan-300',
  amber: 'text-amber-300',
  emerald: 'text-emerald-300',
  rose: 'text-rose-300',
  violet: 'text-violet-300',
};

const MATCH_STATUS_TONE: Record<MatchStatus, BadgeTone> = {
  CREATED: 'neutral',
  LOBBY: 'cyan',
  IN_PROGRESS: 'emerald',
  PAUSED: 'amber',
  INTERRUPTED: 'rose',
  COMPLETED: 'violet',
  CANCELLED: 'rose',
};

export interface StatusBadgeProps {
  readonly label: string;
  readonly tone?: BadgeTone;
  readonly status?: MatchStatus;
  readonly liveDot?: boolean;
}

/**
 * Clean unboxed metadata/status indicator using typography rather than pill capsules.
 * Status dots are strictly reserved for genuine live connection/match telemetry.
 */
export function StatusBadge({ label, tone, status, liveDot = false }: StatusBadgeProps) {
  const resolvedTone = tone ?? (status ? MATCH_STATUS_TONE[status] : 'neutral');

  return (
    <span
      className={[
        'inline-flex items-center gap-2 whitespace-nowrap text-xs font-semibold tracking-wide',
        TONE_TEXT[resolvedTone],
      ].join(' ')}
    >
      {liveDot ? (
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-current" />
      ) : null}
      <span>{label}</span>
    </span>
  );
}

export function MatchTypeBadge({
  gameType,
  mode,
}: {
  readonly gameType: GameType;
  readonly mode: GameMode;
}) {
  return (
    <div className="inline-flex items-center gap-2 text-xs font-semibold">
      <span className={gameType === 'TUG_OF_WAR' ? 'text-amber-300' : 'text-cyan-300'}>
        {gameType === 'TUG_OF_WAR' ? 'Tug of War' : 'Live Quiz'}
      </span>
      <span aria-hidden="true" className="text-slate-600">
        ·
      </span>
      <span className={mode === 'COMPETITION' ? 'text-slate-300' : 'text-violet-300'}>
        {mode === 'COMPETITION' ? 'Competition Mode' : 'Custom Mode'}
      </span>
    </div>
  );
}
