import { Clock3 } from 'lucide-react';
import { memo, useEffect, useRef, useState } from 'react';
import { serverClock } from '../../lib/server-clock';
import { soundEffects } from '../../lib/sound-effects';

export interface StudentQuestionTimerHeaderProps {
  readonly questionLabel: string;
  readonly pointsSummary: string;
  readonly deadlineAtMs: number | null;
  readonly roundDurationSec: number;
  readonly active: boolean;
  readonly playCountdownTicks: boolean;
  readonly soundEnabled: boolean;
  readonly reducedMotion: boolean;
  readonly onExpired?: () => void;
}

/**
 * Isolated memoized countdown header & progress bar for the Student Arena.
 * Runs its 200 ms interval strictly inside this component (and only while `active && deadlineAtMs !== null`),
 * preventing the entire StudentArenaPage tree from re-rendering 5x/sec.
 */
export const StudentQuestionTimerHeader = memo(function StudentQuestionTimerHeader({
  questionLabel,
  pointsSummary,
  deadlineAtMs,
  roundDurationSec,
  active,
  playCountdownTicks,
  soundEnabled,
  reducedMotion,
  onExpired,
}: StudentQuestionTimerHeaderProps) {
  const [remainingMs, setRemainingMs] = useState<number | null>(() =>
    active && deadlineAtMs !== null ? serverClock.remainingMs(deadlineAtMs) : null,
  );
  const lastTickSecRef = useRef<number | null>(null);
  const expiredNotifiedForRef = useRef<number | null>(null);
  const onExpiredRef = useRef(onExpired);
  onExpiredRef.current = onExpired;

  useEffect(() => {
    if (!active || deadlineAtMs === null) {
      setRemainingMs(null);
      lastTickSecRef.current = null;
      return;
    }

    expiredNotifiedForRef.current = null;

    const update = () => {
      const left = serverClock.remainingMs(deadlineAtMs) ?? 0;
      setRemainingMs(left);
      if (left === 0 && expiredNotifiedForRef.current !== deadlineAtMs) {
        expiredNotifiedForRef.current = deadlineAtMs;
        onExpiredRef.current?.();
      }
    };

    update();
    const id = window.setInterval(update, 200);
    return () => window.clearInterval(id);
  }, [active, deadlineAtMs]);

  const remainingSec = remainingMs !== null ? Math.ceil(remainingMs / 1000) : null;

  useEffect(() => {
    if (
      active &&
      playCountdownTicks &&
      remainingSec !== null &&
      remainingSec > 0 &&
      remainingSec <= 5
    ) {
      if (lastTickSecRef.current !== remainingSec) {
        lastTickSecRef.current = remainingSec;
        soundEffects.tick(soundEnabled);
      }
    } else {
      lastTickSecRef.current = null;
    }
  }, [active, playCountdownTicks, remainingSec, soundEnabled]);

  const timerPercent =
    remainingMs !== null && roundDurationSec > 0
      ? Math.max(0, Math.min(100, (remainingMs / (roundDurationSec * 1000)) * 100))
      : 0;
  const isTimerUrgent = remainingSec !== null && remainingSec <= 10;

  return (
    <>
      {remainingSec !== null ? (
        <div className="h-1.5 w-full bg-slate-800/90">
          <div
            className={[
              'h-full',
              reducedMotion ? '' : 'transition-all duration-200',
              isTimerUrgent ? 'bg-rose-400' : 'bg-cyan-400',
            ].join(' ')}
            style={{ width: `${timerPercent}%` }}
          />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 sm:px-8 sm:pt-8">
        <div className="flex items-center gap-2.5 text-xs font-semibold text-cyan-300">
          <span>{questionLabel}</span>
          <span aria-hidden="true" className="text-slate-600">
            ·
          </span>
          <span className="text-slate-400">{pointsSummary}</span>
        </div>

        {remainingSec !== null ? (
          <div
            aria-live="off"
            className={[
              'inline-flex items-center gap-2 rounded-xl border px-3.5 py-1.5 font-mono text-base font-bold tabular-nums',
              isTimerUrgent
                ? 'border-rose-400/50 bg-rose-500/15 text-rose-200'
                : 'border-slate-700 bg-[#070c1b] text-white',
            ].join(' ')}
          >
            <Clock3 className="h-4 w-4" />
            <span>{remainingSec}s</span>
          </div>
        ) : null}
      </div>
    </>
  );
});

export interface ProjectorCountdownTimerProps {
  readonly deadlineAtMs: number | null;
  readonly active: boolean;
  readonly soundEnabled: boolean;
}

/**
 * Isolated memoized countdown badge for the 16:9 Projector Stage,
 * synchronized directly with the shared `serverClock` singleton updated by NimbusRealtimeClient.
 */
export const ProjectorCountdownTimer = memo(function ProjectorCountdownTimer({
  deadlineAtMs,
  active,
  soundEnabled,
}: ProjectorCountdownTimerProps) {
  const [remainingMs, setRemainingMs] = useState<number>(() =>
    active && deadlineAtMs !== null ? (serverClock.remainingMs(deadlineAtMs) ?? 0) : 0,
  );
  const lastTickSecRef = useRef<number | null>(null);

  useEffect(() => {
    if (!active || deadlineAtMs === null) {
      setRemainingMs(0);
      lastTickSecRef.current = null;
      return;
    }

    const tick = () => {
      const left = serverClock.remainingMs(deadlineAtMs) ?? 0;
      setRemainingMs(left);
      const sec = Math.ceil(left / 1000);
      if (sec > 0 && sec <= 5 && sec !== lastTickSecRef.current) {
        lastTickSecRef.current = sec;
        soundEffects.tick(soundEnabled);
      }
    };

    tick();
    const id = window.setInterval(tick, 200);
    return () => window.clearInterval(id);
  }, [active, deadlineAtMs, soundEnabled]);

  const remainingSec = Math.ceil(remainingMs / 1000);
  const timerUrgent = remainingSec > 0 && remainingSec <= 10;

  return (
    <div
      className={[
        'flex items-center gap-3 rounded-2xl border px-5 py-3',
        timerUrgent
          ? 'border-rose-400/60 bg-rose-500/15 text-rose-100'
          : 'border-cyan-400/45 bg-cyan-500/12 text-cyan-100',
      ].join(' ')}
    >
      <Clock3 className="h-7 w-7" />
      <span className="font-mono text-4xl font-black tabular-nums">{remainingSec}s</span>
    </div>
  );
});
