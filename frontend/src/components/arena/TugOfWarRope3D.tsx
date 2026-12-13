import { Crown, Shield, Users } from 'lucide-react';
import type { TugLiveStateView } from '../../contracts/api';
import type { PublicParticipant } from '../../contracts/ws';
import {
  formatDurationMs,
  formatScoreMilli,
  ropePositionToLeftPercent,
} from '../../lib/match-rules';

export interface TugOfWarRope3DProps {
  readonly tugState: TugLiveStateView;
  readonly participants?: readonly PublicParticipant[];
  readonly myParticipantId?: string;
  readonly matchStatus?: string;
  readonly projectorScale?: boolean;
}

export function TugOfWarRope3D({
  tugState,
  participants = [],
  myParticipantId,
  matchStatus,
  projectorScale = false,
}: TugOfWarRope3DProps) {
  const leftPercent = ropePositionToLeftPercent(tugState.ropePosition);
  const clampedPercent = Math.max(8, Math.min(92, leftPercent));
  const teamA = tugState.teams.A;
  const teamB = tugState.teams.B;

  const teamAMembers = participants.filter((p) => p.teamId === 'A');
  const teamBMembers = participants.filter((p) => p.teamId === 'B');

  const isCompleted = matchStatus === 'COMPLETED';
  const winnerLabel =
    tugState.leadingTeamId === 'TIE'
      ? isCompleted
        ? 'Exact tie'
        : 'Deadlocked at center'
      : isCompleted
        ? `Team ${tugState.leadingTeamId} wins the arena`
        : `Team ${tugState.leadingTeamId} leads`;

  return (
    <section
      aria-label="Tug of War live rope arena"
      className="surface-panel overflow-hidden rounded-3xl"
    >
      {/* Top scoreboard bar */}
      <div className="grid grid-cols-1 gap-4 border-b border-slate-800/80 px-5 py-5 sm:grid-cols-[1fr_auto_1fr] sm:items-center sm:px-7">
        {/* Team A (Left — Electric Cyan) */}
        <div className="flex items-center justify-between gap-4 sm:justify-start">
          <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-cyan-400/35 bg-cyan-500/15 font-display text-xl font-black text-cyan-200">
            A
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className={`font-display font-bold text-white ${projectorScale ? 'text-2xl' : 'text-lg'}`}>
                Team A
              </h3>
              <span className="text-xs text-slate-400">
                {teamA.playerCount} {teamA.playerCount === 1 ? 'player' : 'players'}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 tabular-nums">
              <span>{teamA.totalCorrect} correct</span>
              <span aria-hidden="true">·</span>
              <span>{teamA.finishedCount}/{teamA.playerCount} finished</span>
              <span aria-hidden="true">·</span>
              <span>{formatDurationMs(teamA.aggregateAnswerTimeMs)}</span>
            </div>
          </div>
          <div className="ml-auto text-right">
            <p className={`font-mono font-bold text-cyan-200 tabular-nums ${projectorScale ? 'text-4xl' : 'text-2xl sm:text-3xl'}`}>
              {formatScoreMilli(teamA.totalScoreMilli)}
            </p>
            <p className="text-[11px] text-slate-400">pts</p>
          </div>
        </div>

        {/* Center Status / Lead */}
        <div className="flex flex-col items-center justify-center text-center">
          <div className="flex items-center gap-2 font-display text-sm font-bold text-white sm:text-base">
            {isCompleted && tugState.leadingTeamId !== 'TIE' ? (
              <Crown className="h-4 w-4 text-amber-300" />
            ) : (
              <Shield className="h-4 w-4 text-slate-400" />
            )}
            <span>{winnerLabel}</span>
          </div>
          <p className="mt-1 font-mono text-xs text-slate-400 tabular-nums">
            Rope {tugState.ropePosition > 0 ? `+${tugState.ropePosition} A` : tugState.ropePosition < 0 ? `${tugState.ropePosition} B` : '0 Center'}
          </p>
        </div>

        {/* Team B (Right — Championship Amber) */}
        <div className="flex items-center justify-between gap-4 sm:flex-row-reverse sm:justify-start">
          <div className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl border border-amber-400/35 bg-amber-500/15 font-display text-xl font-black text-amber-200">
            B
          </div>
          <div className="min-w-0 sm:text-right">
            <div className="flex items-center gap-2 sm:justify-end">
              <h3 className={`font-display font-bold text-white ${projectorScale ? 'text-2xl' : 'text-lg'}`}>
                Team B
              </h3>
              <span className="text-xs text-slate-400">
                {teamB.playerCount} {teamB.playerCount === 1 ? 'player' : 'players'}
              </span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400 tabular-nums sm:justify-end">
              <span>{teamB.totalCorrect} correct</span>
              <span aria-hidden="true">·</span>
              <span>{teamB.finishedCount}/{teamB.playerCount} finished</span>
              <span aria-hidden="true">·</span>
              <span>{formatDurationMs(teamB.aggregateAnswerTimeMs)}</span>
            </div>
          </div>
          <div className="ml-auto text-right sm:ml-0 sm:mr-auto sm:text-left">
            <p className={`font-mono font-bold text-amber-200 tabular-nums ${projectorScale ? 'text-4xl' : 'text-2xl sm:text-3xl'}`}>
              {formatScoreMilli(teamB.totalScoreMilli)}
            </p>
            <p className="text-[11px] text-slate-400">pts</p>
          </div>
        </div>
      </div>

      {/* Dimensional 3D Braided Rope Arena Stage */}
      <div className={`tug-pit-floor relative px-5 ${projectorScale ? 'py-14 sm:px-10' : 'py-9 sm:px-8'}`}>
        {/* Perspective arena floor guidelines */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-16 opacity-35"
          style={{
            backgroundImage:
              'linear-gradient(90deg, rgba(148,163,184,0.18) 1px, transparent 1px)',
            backgroundSize: '10% 100%',
            maskImage: 'linear-gradient(to top, #000, transparent)',
          }}
        />

        {/* End-zone victory markers */}
        <div className="mb-3 flex items-center justify-between text-[11px] font-semibold text-slate-400">
          <span className="text-cyan-300">Team A Pull Zone</span>
          <span>Center Line</span>
          <span className="text-amber-300">Team B Pull Zone</span>
        </div>

        {/* Rope Track Container */}
        <div className="relative h-20 w-full select-none">
          {/* Team A Zone Highlight */}
          <div
            aria-hidden="true"
            className="absolute inset-y-3 left-0 w-1/2 rounded-l-2xl border-y border-l border-cyan-400/20 bg-gradient-to-r from-cyan-500/15 to-transparent"
          />
          {/* Team B Zone Highlight */}
          <div
            aria-hidden="true"
            className="absolute inset-y-3 right-0 w-1/2 rounded-r-2xl border-y border-r border-amber-400/20 bg-gradient-to-l from-amber-500/15 to-transparent"
          />

          {/* Center Pit Line */}
          <div
            aria-hidden="true"
            className="absolute inset-y-1 left-1/2 w-0.5 -translate-x-1/2 bg-white/45 shadow-[0_0_12px_rgba(255,255,255,0.45)]"
          />

          {/* Scale Tick Marks (-75, -50, -25, +25, +50, +75) */}
          {[12.5, 25, 37.5, 62.5, 75, 87.5].map((pct) => (
            <div
              key={pct}
              aria-hidden="true"
              className="absolute top-3 bottom-3 w-px bg-slate-600/35"
              style={{ left: `${pct}%` }}
            />
          ))}

          {/* Realistic Braided Dimensional Rope SVG */}
          <div className="absolute inset-x-2 top-1/2 -translate-y-1/2 overflow-hidden rounded-full">
            <svg
              viewBox="0 0 1000 32"
              preserveAspectRatio="none"
              className="tug-rope-smooth h-5 w-full sm:h-6"
              style={{
                transform: `translateX(${(clampedPercent - 50) * 0.25}%)`,
                filter: 'drop-shadow(0 8px 10px rgba(0, 0, 0, 0.72))',
              }}
              aria-hidden="true"
            >
              <defs>
                <linearGradient id="nimbusRopeGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stopColor="#fde68a" />
                  <stop offset="35%" stopColor="#d97706" />
                  <stop offset="70%" stopColor="#92400e" />
                  <stop offset="100%" stopColor="#451a03" />
                </linearGradient>
                <pattern
                  id="nimbusRopeBraid"
                  width="22"
                  height="32"
                  patternUnits="userSpaceOnUse"
                  patternTransform="skewX(-28)"
                >
                  <rect width="22" height="32" fill="url(#nimbusRopeGrad)" />
                  <path
                    d="M0 0 L11 32 M11 0 L22 32"
                    stroke="rgba(255,251,235,0.34)"
                    strokeWidth="2.4"
                  />
                  <path
                    d="M5 0 L16 32"
                    stroke="rgba(69,26,3,0.48)"
                    strokeWidth="2.8"
                  />
                </pattern>
              </defs>
              <rect x="0" y="6" width="1000" height="20" rx="10" fill="url(#nimbusRopeBraid)" />
              {/* Top specular fiber highlight */}
              <rect x="0" y="8" width="1000" height="3.5" rx="2" fill="rgba(255,255,255,0.22)" />
            </svg>
          </div>

          {/* Authoritative Center Flag / Knot Marker */}
          <div
            data-testid="tug-rope-knot"
            data-rope-position={tugState.ropePosition}
            className="tug-knot-smooth absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2"
            style={{ left: `${clampedPercent}%` }}
          >
            <div className="relative flex flex-col items-center">
              <div
                className={[
                  'h-10 w-5 rounded-md border-2 shadow-[0_8px_22px_rgba(0,0,0,0.75)]',
                  tugState.leadingTeamId === 'A'
                    ? 'border-cyan-200 bg-gradient-to-b from-cyan-300 to-blue-600'
                    : tugState.leadingTeamId === 'B'
                      ? 'border-amber-100 bg-gradient-to-b from-amber-300 to-orange-600'
                      : 'border-white bg-gradient-to-b from-slate-200 to-slate-500',
                ].join(' ')}
              />
              {/* Hanging pennant marker */}
              <div
                className={[
                  'mt-0.5 h-3.5 w-3.5 rotate-45 rounded-xs border',
                  tugState.leadingTeamId === 'A'
                    ? 'border-cyan-200 bg-cyan-400'
                    : tugState.leadingTeamId === 'B'
                      ? 'border-amber-200 bg-amber-400'
                      : 'border-slate-200 bg-slate-300',
                ].join(' ')}
              />
            </div>
          </div>
        </div>
      </div>

      {/* Team Rosters when available */}
      {(teamAMembers.length > 0 || teamBMembers.length > 0) && (
        <div className="grid gap-4 border-t border-slate-800/80 px-5 py-4 sm:grid-cols-2 sm:px-7">
          <div>
            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-cyan-200">
              <Users className="h-3.5 w-3.5" /> Team A Roster ({teamAMembers.length}/5)
            </p>
            <div className="space-y-1.5">
              {teamAMembers.map((p) => (
                <div
                  key={p.participantId}
                  className={[
                    'flex items-center justify-between rounded-xl border px-3 py-2 text-xs',
                    p.participantId === myParticipantId
                      ? 'border-cyan-400/40 bg-cyan-500/10 text-white'
                      : 'border-slate-800 bg-slate-900/50 text-slate-300',
                  ].join(' ')}
                >
                  <span className="truncate font-medium">
                    {p.displayName}
                    {p.participantId === myParticipantId ? ' (You)' : ''}
                  </span>
                  <span className="flex shrink-0 items-center gap-2.5 font-mono tabular-nums">
                    {p.scoreMilli !== null ? (
                      <span className="text-cyan-200">{formatScoreMilli(p.scoreMilli)} pts</span>
                    ) : null}
                    <span className={p.connected ? 'text-emerald-300' : 'text-slate-500'}>
                      {p.connected ? 'Online' : 'Offline'}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-amber-200">
              <Users className="h-3.5 w-3.5" /> Team B Roster ({teamBMembers.length}/5)
            </p>
            <div className="space-y-1.5">
              {teamBMembers.map((p) => (
                <div
                  key={p.participantId}
                  className={[
                    'flex items-center justify-between rounded-xl border px-3 py-2 text-xs',
                    p.participantId === myParticipantId
                      ? 'border-amber-400/40 bg-amber-500/10 text-white'
                      : 'border-slate-800 bg-slate-900/50 text-slate-300',
                  ].join(' ')}
                >
                  <span className="truncate font-medium">
                    {p.displayName}
                    {p.participantId === myParticipantId ? ' (You)' : ''}
                  </span>
                  <span className="flex shrink-0 items-center gap-2.5 font-mono tabular-nums">
                    {p.scoreMilli !== null ? (
                      <span className="text-amber-200">{formatScoreMilli(p.scoreMilli)} pts</span>
                    ) : null}
                    <span className={p.connected ? 'text-emerald-300' : 'text-slate-500'}>
                      {p.connected ? 'Online' : 'Offline'}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
