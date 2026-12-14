import { Medal, Trophy } from 'lucide-react';
import type { LeaderboardEntry } from '../../contracts/ws';
import { formatDurationMs, formatScoreMilli } from '../../lib/match-rules';

export interface LeaderboardTableProps {
  readonly entries: readonly LeaderboardEntry[];
  readonly myParticipantId?: string;
  readonly maxRows?: number;
  readonly title?: string;
  readonly projectorScale?: boolean;
}

export function LeaderboardTable({
  entries,
  myParticipantId,
  maxRows = 25,
  title = 'Live Standings',
  projectorScale = false,
}: LeaderboardTableProps) {
  const visible = entries.slice(0, maxRows);

  if (visible.length === 0) {
    return null;
  }

  return (
    <section aria-label={title} className="surface-panel overflow-hidden rounded-3xl">
      <div className="flex items-center justify-between border-b border-slate-800/80 px-5 py-4 sm:px-6">
        <div className="flex items-center gap-2.5">
          <Trophy className="h-5 w-5 text-amber-300" />
          <h2 className={`font-display font-bold text-white ${projectorScale ? 'text-2xl' : 'text-lg'}`}>
            {title}
          </h2>
        </div>
        <span className="text-xs text-slate-400 tabular-nums">
          Showing top {visible.length} of {entries.length}
        </span>
      </div>

      {/* Top 3 Podium Strip for 3+ entries */}
      {visible.length >= 3 && (
        <div className="grid gap-3 border-b border-slate-800/80 bg-[#080d1d]/70 px-5 py-4 sm:grid-cols-3 sm:px-6">
          {visible.slice(0, 3).map((entry) => {
            const medalTone =
              entry.rank === 1
                ? 'border-amber-400/45 bg-amber-400/10 text-amber-200'
                : entry.rank === 2
                  ? 'border-slate-300/35 bg-slate-300/10 text-slate-200'
                  : 'border-orange-400/35 bg-orange-400/10 text-orange-200';
            return (
              <div
                key={entry.participantId}
                className={[
                  'rounded-2xl border p-4',
                  medalTone,
                  entry.participantId === myParticipantId ? 'ring-1 ring-cyan-300' : '',
                ].join(' ')}
              >
                <div className="flex items-center justify-between text-xs font-bold">
                  <span className="inline-flex items-center gap-1.5">
                    <Medal className="h-3.5 w-3.5" />
                    Rank #{entry.rank}
                  </span>
                  {entry.teamId ? <span>Team {entry.teamId}</span> : null}
                </div>
                <p className={`mt-2 truncate font-display font-bold text-white ${projectorScale ? 'text-xl' : 'text-base'}`}>
                  {entry.displayName}
                </p>
                <div className="mt-2 flex items-baseline justify-between font-mono text-xs tabular-nums">
                  <span className={`font-bold text-white ${projectorScale ? 'text-2xl' : 'text-lg'}`}>
                    {formatScoreMilli(entry.scoreMilli)}
                    <span className="ml-1 text-[11px] font-normal text-slate-400">pts</span>
                  </span>
                  <span className="text-slate-300">{formatDurationMs(entry.totalAnswerTimeMs)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Detailed Rankings Table */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-800/80 text-[11px] font-semibold text-slate-400">
              <th className="px-5 py-3 sm:px-6">Rank</th>
              <th className="px-3 py-3">Participant</th>
              <th className="hidden px-3 py-3 text-right sm:table-cell">Accuracy</th>
              <th className="px-3 py-3 text-right">Time</th>
              <th className="px-5 py-3 text-right sm:px-6">Score</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {visible.map((entry) => {
              const isMe = entry.participantId === myParticipantId;
              return (
                <tr
                  key={entry.participantId}
                  className={
                    isMe
                      ? 'bg-cyan-500/12 text-white'
                      : 'text-slate-200 transition-colors hover:bg-white/[0.02]'
                  }
                >
                  <td className="px-5 py-3 font-mono text-sm font-bold text-cyan-200 tabular-nums sm:px-6">
                    #{entry.rank}
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-2">
                      <span className={`font-medium text-white ${projectorScale ? 'text-lg' : 'text-sm'}`}>
                        {entry.displayName}
                      </span>
                      {isMe ? (
                        <span className="text-xs font-semibold text-cyan-300">(You)</span>
                      ) : null}
                      {entry.teamId ? (
                        <span
                          className={`text-xs font-semibold ${entry.teamId === 'A' ? 'text-cyan-300' : 'text-amber-300'}`}
                        >
                          · Team {entry.teamId}
                        </span>
                      ) : null}
                    </div>
                  </td>
                  <td className="hidden px-3 py-3 text-right font-mono text-xs text-slate-400 tabular-nums sm:table-cell">
                    {entry.correctCount !== null && entry.wrongCount !== null
                      ? `${entry.correctCount} / ${entry.correctCount + entry.wrongCount + (entry.unansweredCount ?? 0)}`
                      : '—'}
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-xs text-slate-300 tabular-nums">
                    {formatDurationMs(entry.totalAnswerTimeMs)}
                  </td>
                  <td
                    className={`px-5 py-3 text-right font-mono font-bold text-white tabular-nums sm:px-6 ${projectorScale ? 'text-xl' : 'text-sm'}`}
                  >
                    {formatScoreMilli(entry.scoreMilli)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
