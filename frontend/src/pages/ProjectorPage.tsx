import {
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Clock3,
  Crown,
  Maximize2,
  Minimize2,
  PauseCircle,
  Radio,
  RefreshCw,
  Sparkles,
  Users,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { LeaderboardTable } from '../components/arena/LeaderboardTable';
import { QrCodeCard } from '../components/arena/QrCodeCard';
import { TugOfWarRope3D } from '../components/arena/TugOfWarRope3D';
import { Button } from '../components/ui/Button';
import { ConnectionStatus, type ConnectionHealthState } from '../components/ui/ConnectionStatus';
import { LoadingIndicator } from '../components/ui/LoadingIndicator';
import { StatusBadge } from '../components/ui/StatusBadge';
import type {
  CoordinatorMatchSummary,
  EngineSnapshotView,
  HostCommandName,
} from '../contracts/api';
import type {
  LeaderboardEntry,
  PublicParticipant,
  PublicQuestion,
  ServerWsMessage,
} from '../contracts/ws';
import { usePreferences } from '../hooks/usePreferences';
import { useRealtimeConnection } from '../hooks/useRealtimeConnection';
import { getAdminToken } from '../lib/admin-session';
import { NimbusApiClient } from '../lib/api-client';
import {
  buildJoinLink,
  formatMatchStatus,
  getAvailableHostCommands,
} from '../lib/match-rules';
import type { RealtimeCredential } from '../lib/realtime-client';
import { ServerClock } from '../lib/server-clock';
import { soundEffects } from '../lib/sound-effects';

interface MatchDetails {
  readonly registry: CoordinatorMatchSummary;
  readonly engine: EngineSnapshotView;
}

function makeCommandId(): string {
  return crypto.randomUUID().replaceAll('-', '').slice(0, 20);
}

function mapConnectionState(status: string): ConnectionHealthState {
  switch (status) {
    case 'connected':
      return 'CONNECTED';
    case 'connecting':
    case 'authenticating':
      return 'CONNECTING';
    case 'reconnecting':
      return 'RECONNECTING';
    case 'error':
      return 'ERROR';
    case 'closed':
      return 'OFFLINE';
    default:
      return 'READY';
  }
}

export function ProjectorPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { soundEnabled, toggleSound, reducedMotion, toggleReducedMotion } = usePreferences();

  const api = useMemo(
    () => new NimbusApiClient({ getAccessToken: () => getAdminToken() }),
    [],
  );

  const [matches, setMatches] = useState<CoordinatorMatchSummary[]>([]);
  const [selectedMatch, setSelectedMatch] = useState<MatchDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [hostCredential, setHostCredential] = useState<RealtimeCredential | null>(null);
  const [participants, setParticipants] = useState<PublicParticipant[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [activeQuestion, setActiveQuestion] = useState<PublicQuestion | null>(null);
  const [roundDeadlineMs, setRoundDeadlineMs] = useState<number | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(0);

  const [dockOpen, setDockOpen] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const serverClockRef = useRef(new ServerClock());
  const lastTickSecRef = useRef<number | null>(null);

  const loadMatch = useCallback(
    async (matchId: string) => {
      setBusy(true);
      setError('');
      try {
        const details = await api.matchDetails<MatchDetails>(matchId);
        serverClockRef.current.synchronize(details.engine.serverNowMs);
        setSelectedMatch(details);
        setParticipants([]);
        setLeaderboard([]);
        setActiveQuestion(null);
        setRoundDeadlineMs(details.engine.activeRound?.deadlineAtMs ?? null);

        if (!['COMPLETED', 'CANCELLED'].includes(details.engine.status)) {
          try {
            const host = await api.createHostSession<{ sessionToken: string }>(matchId);
            setHostCredential({ type: 'session', token: host.sessionToken });
          } catch {
            setHostCredential(null);
          }
        } else {
          setHostCredential(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to load match for projector.');
      } finally {
        setBusy(false);
      }
    },
    [api],
  );

  // Initial load: resolve ?matchId= or activeMatch or latest match
  useEffect(() => {
    let cancelled = false;
    async function bootstrap(): Promise<void> {
      setLoading(true);
      try {
        const [listRes, activeRes] = await Promise.all([
          api.listMatches<CoordinatorMatchSummary>(),
          api.activeMatch<CoordinatorMatchSummary>().catch(() => ({ activeMatch: null })),
        ]);
        if (cancelled) return;
        setMatches(listRes.matches);

        const paramId = searchParams.get('matchId');
        const targetId =
          paramId || activeRes.activeMatch?.matchId || listRes.matches[0]?.matchId || null;
        if (targetId) {
          await loadMatch(targetId);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to reach NIMBUS Worker.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [api, loadMatch, searchParams]);

  // Track browser fullscreen state
  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Server-synced countdown timer tick
  useEffect(() => {
    if (!roundDeadlineMs || selectedMatch?.engine.status !== 'IN_PROGRESS') {
      setRemainingMs(0);
      return;
    }
    const tick = () => {
      const left = serverClockRef.current.remainingMs(roundDeadlineMs) ?? 0;
      setRemainingMs(left);
      const sec = Math.ceil(left / 1000);
      if (sec > 0 && sec <= 5 && sec !== lastTickSecRef.current) {
        lastTickSecRef.current = sec;
        soundEffects.tick(soundEnabled);
      }
    };
    tick();
    const id = window.setInterval(tick, 150);
    return () => window.clearInterval(id);
  }, [roundDeadlineMs, selectedMatch?.engine.status, soundEnabled]);

  const handleHostMessage = useCallback(
    (message: ServerWsMessage) => {
      switch (message.type) {
        case 'connection.ack':
        case 'auth.validated':
        case 'pong':
          serverClockRef.current.synchronize(message.serverNowMs);
          break;
        case 'lobby.snapshot':
          setParticipants(message.participants);
          break;
        case 'player.joined':
          setParticipants((current) => [
            ...current.filter((p) => p.participantId !== message.participant.participantId),
            message.participant,
          ]);
          break;
        case 'player.disconnected':
          setParticipants((current) =>
            current.map((p) =>
              p.participantId === message.participantId ? { ...p, connected: false } : p,
            ),
          );
          break;
        case 'question.delivered':
          serverClockRef.current.synchronize(message.serverNowMs);
          setActiveQuestion(message.question);
          setRoundDeadlineMs(message.deadlineAtMs);
          lastTickSecRef.current = null;
          soundEffects.select(soundEnabled);
          break;
        case 'timer.sync':
          serverClockRef.current.synchronize(message.serverNowMs);
          setRoundDeadlineMs(message.deadlineAtMs);
          if (message.roundStatus !== 'ACTIVE') {
            setRemainingMs(0);
          }
          break;
        case 'leaderboard.updated':
          setLeaderboard(message.entries);
          if (message.tugState) {
            setSelectedMatch((current) =>
              current
                ? { ...current, engine: { ...current.engine, tugState: message.tugState } }
                : current,
            );
          }
          break;
        case 'reconnect.snapshot':
          serverClockRef.current.synchronize(message.serverNowMs);
          setParticipants(message.leaderboard.map(({ rank: _rank, ...p }) => p));
          setLeaderboard(message.leaderboard);
          setActiveQuestion(message.currentQuestion);
          setRoundDeadlineMs(message.activeRound?.deadlineAtMs ?? null);
          setSelectedMatch((current) =>
            current
              ? {
                  ...current,
                  engine: {
                    ...current.engine,
                    status: message.matchStatus,
                    interruptedReason: message.interruptedReason,
                    resultsPublished: message.resultsPublished,
                    ...(message.tugState ? { tugState: message.tugState } : {}),
                  },
                }
              : current,
          );
          break;
        case 'match.state':
          serverClockRef.current.synchronize(message.serverNowMs);
          if (message.status === 'COMPLETED') {
            soundEffects.victory(soundEnabled);
          }
          setSelectedMatch((current) =>
            current
              ? {
                  ...current,
                  engine: {
                    ...current.engine,
                    status: message.status,
                    currentQuestionIndex: message.currentQuestionIndex,
                    interruptedReason: message.interruptedReason,
                    resultsPublished: message.resultsPublished,
                    eventSeq: message.eventSeq,
                    ...(message.tugState ? { tugState: message.tugState } : {}),
                  },
                }
              : current,
          );
          break;
        default:
          break;
      }
    },
    [soundEnabled],
  );

  const hostRealtime = useRealtimeConnection({
    matchId: selectedMatch?.engine.matchId ?? null,
    credential: hostCredential,
    onMessage: handleHostMessage,
    onCredential: setHostCredential,
  });

  async function toggleFullscreen(): Promise<void> {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen may be blocked inside embedded iframes.
    }
  }

  async function runHostCommand(command: HostCommandName): Promise<void> {
    if (!selectedMatch) return;
    setBusy(true);
    setError('');
    try {
      const latest = await api.matchDetails<MatchDetails>(selectedMatch.engine.matchId);
      await api.sendHostCommand(selectedMatch.engine.matchId, {
        commandId: makeCommandId(),
        command,
        expectedEventSeq: latest.engine.eventSeq,
      });
      const updated = await api.matchDetails<MatchDetails>(selectedMatch.engine.matchId);
      setSelectedMatch(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Host command failed.');
    } finally {
      setBusy(false);
    }
  }

  const availableCommands = useMemo(() => {
    if (!selectedMatch) return [];
    return getAvailableHostCommands(
      selectedMatch.engine.gameType,
      selectedMatch.engine.status,
      selectedMatch.engine.resultsPublished,
    );
  }, [selectedMatch]);

  const joinUrl = selectedMatch
    ? buildJoinLink(window.location.origin, selectedMatch.engine.matchId)
    : '';
  const remainingSec = Math.ceil(remainingMs / 1000);
  const timerUrgent = remainingSec > 0 && remainingSec <= 10;

  return (
    <div className="arena-shell-bg flex min-h-screen flex-col text-slate-100">
      {/* Minimal Cinema Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 bg-[#050814]/88 px-5 py-3 backdrop-blur-xl sm:px-8">
        <div className="flex items-center gap-4">
          <Link
            to="/admin"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 transition-colors hover:text-cyan-200"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Admin
          </Link>
          <span aria-hidden="true" className="text-slate-700">
            |
          </span>
          <div className="flex items-center gap-2">
            <Radio className="h-4 w-4 text-cyan-300" />
            <span className="font-display text-sm font-extrabold tracking-tight text-white">
              NIMBUS PROJECTOR STAGE
            </span>
          </div>
          {selectedMatch && (
            <StatusBadge
              label={formatMatchStatus(selectedMatch.engine.status)}
              status={selectedMatch.engine.status}
              liveDot={selectedMatch.engine.status === 'IN_PROGRESS'}
            />
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {matches.length > 0 && (
            <select
              aria-label="Switch projected competition"
              value={selectedMatch?.engine.matchId ?? ''}
              onChange={(e) => {
                if (e.target.value) {
                  setSearchParams({ matchId: e.target.value });
                  void loadMatch(e.target.value);
                }
              }}
              className="rounded-xl border border-slate-700/80 bg-[#090f22] px-3 py-1.5 text-xs text-white outline-none focus:border-cyan-400"
            >
              {matches.map((m) => (
                <option key={m.matchId} value={m.matchId}>
                  {m.title} ({formatMatchStatus(m.status)})
                </option>
              ))}
            </select>
          )}

          {selectedMatch && (
            <ConnectionStatus state={mapConnectionState(hostRealtime.status)} />
          )}

          <button
            type="button"
            onClick={toggleSound}
            aria-label={soundEnabled ? 'Mute projector audio' : 'Enable projector audio'}
            className="rounded-xl border border-slate-800 bg-slate-900/70 p-2 text-slate-300 hover:border-slate-700 hover:text-white"
          >
            {soundEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
          </button>

          <button
            type="button"
            onClick={toggleReducedMotion}
            aria-label={reducedMotion ? 'Enable animations' : 'Reduce motion'}
            title={reducedMotion ? 'Motion reduced' : 'Full motion'}
            className="rounded-xl border border-slate-800 bg-slate-900/70 p-2 text-slate-300 hover:border-slate-700 hover:text-white"
          >
            <Sparkles className={`h-4 w-4 ${reducedMotion ? 'opacity-40' : 'text-cyan-300'}`} />
          </button>

          <Button
            size="sm"
            variant="secondary"
            onClick={() => void toggleFullscreen()}
            leftIcon={
              isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />
            }
          >
            {isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
          </Button>
        </div>
      </header>

      {/* Main 16:9 Auditorium Stage */}
      <main className="mx-auto flex w-full max-w-[1600px] flex-1 flex-col justify-center px-6 py-8 sm:px-10">
        {loading ? (
          <LoadingIndicator centered size="lg" label="Connecting to projector stage…" />
        ) : !selectedMatch ? (
          <div className="surface-panel mx-auto max-w-xl rounded-3xl p-10 text-center">
            <h1 className="font-display text-3xl font-extrabold text-white">
              No Active Competition Ready
            </h1>
            <p className="mt-3 text-base text-slate-400">
              Create a Live Quiz or Tug of War competition in the Admin Command Center to broadcast
              it on this auditorium display.
            </p>
            <div className="mt-6 flex justify-center gap-3">
              <Link to="/admin">
                <Button variant="primary" size="lg">
                  Open Admin Console
                </Button>
              </Link>
              <Button
                variant="secondary"
                size="lg"
                onClick={() => window.location.reload()}
                leftIcon={<RefreshCw className="h-4 w-4" />}
              >
                Reload
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            {error && (
              <div
                role="alert"
                className="rounded-2xl border border-rose-500/40 bg-rose-500/12 px-5 py-3 text-sm text-rose-100"
              >
                {error}
              </div>
            )}

            {/* Auditorium Header Banner */}
            <div className="flex flex-wrap items-end justify-between gap-6">
              <div>
                <p className="text-sm font-semibold text-cyan-300">
                  {selectedMatch.engine.gameType === 'LIVE_QUIZ'
                    ? 'NIMBUS Live Quiz Arena'
                    : 'NIMBUS Tug of War Arena'}{' '}
                  · {selectedMatch.engine.mode === 'COMPETITION' ? 'Official Competition' : 'Custom Mode'}
                </p>
                <h1 className="mt-1 font-display text-4xl font-black tracking-tight text-white sm:text-5xl">
                  {selectedMatch.engine.title}
                </h1>
              </div>

              <div className="flex items-center gap-6">
                <div className="text-right">
                  <p className="text-xs font-medium text-slate-400">Joined Players</p>
                  <p className="font-mono text-3xl font-bold text-cyan-200 tabular-nums">
                    {participants.length}
                  </p>
                </div>

                {selectedMatch.engine.status === 'IN_PROGRESS' &&
                  selectedMatch.engine.gameType === 'LIVE_QUIZ' &&
                  roundDeadlineMs && (
                    <div
                      className={[
                        'flex items-center gap-3 rounded-2xl border px-5 py-3',
                        timerUrgent
                          ? 'border-rose-400/60 bg-rose-500/15 text-rose-100'
                          : 'border-cyan-400/45 bg-cyan-500/12 text-cyan-100',
                      ].join(' ')}
                    >
                      <Clock3 className="h-7 w-7" />
                      <span className="font-mono text-4xl font-black tabular-nums">
                        {remainingSec}s
                      </span>
                    </div>
                  )}
              </div>
            </div>

            {/* STAGE 1: LOBBY / CREATED (Big QR + Live Roster) */}
            {['CREATED', 'LOBBY'].includes(selectedMatch.engine.status) && (
              <div className="grid gap-8 lg:grid-cols-[420px_1fr]">
                <section className="surface-stage flex flex-col items-center justify-center rounded-[2rem] p-8">
                  <p className="mb-4 font-display text-xl font-bold text-white">
                    Scan to Enter Arena
                  </p>
                  <QrCodeCard
                    url={joinUrl}
                    matchId={selectedMatch.engine.matchId}
                    size="lg"
                  />
                  <p className="mt-4 text-xs text-slate-400">
                    Open on any phone browser · Name + 7-digit Student ID
                  </p>
                </section>

                <section className="surface-panel rounded-[2rem] p-8">
                  <div className="flex items-center justify-between border-b border-slate-800/80 pb-4">
                    <div className="flex items-center gap-3">
                      <Users className="h-6 w-6 text-cyan-300" />
                      <h2 className="font-display text-2xl font-bold text-white">
                        Live Waiting Room Roster
                      </h2>
                    </div>
                    <span className="font-mono text-lg font-bold text-cyan-200 tabular-nums">
                      {participants.length} ready
                    </span>
                  </div>

                  {selectedMatch.engine.gameType === 'TUG_OF_WAR' ? (
                    <div className="mt-6 grid gap-6 sm:grid-cols-2">
                      {(['A', 'B'] as const).map((team) => {
                        const members = participants.filter((p) => p.teamId === team);
                        const accent =
                          team === 'A'
                            ? 'border-cyan-400/35 bg-cyan-500/8 text-cyan-200'
                            : 'border-amber-400/35 bg-amber-500/8 text-amber-200';
                        return (
                          <div key={team} className={`rounded-3xl border p-6 ${accent}`}>
                            <div className="flex items-center justify-between">
                              <h3 className="font-display text-2xl font-black text-white">
                                Team {team}
                              </h3>
                              <span className="font-mono text-lg font-bold tabular-nums">
                                {members.length} / 5
                              </span>
                            </div>
                            <div className="mt-4 space-y-2.5">
                              {members.length === 0 ? (
                                <p className="text-sm text-slate-400">Waiting for players…</p>
                              ) : (
                                members.map((m) => (
                                  <div
                                    key={m.participantId}
                                    className="flex items-center justify-between rounded-2xl bg-slate-950/65 px-4 py-3 text-base font-semibold text-white"
                                  >
                                    <span className="truncate">{m.displayName}</span>
                                    <span
                                      className={`text-xs ${m.connected ? 'text-emerald-300' : 'text-slate-500'}`}
                                    >
                                      {m.connected ? 'Online' : 'Offline'}
                                    </span>
                                  </div>
                                ))
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : participants.length === 0 ? (
                    <div className="flex min-h-[260px] flex-col items-center justify-center text-center">
                      <p className="font-display text-2xl font-bold text-slate-300">
                        Waiting for students to check in…
                      </p>
                      <p className="mt-2 text-sm text-slate-400">
                        Project this QR code on the main hall screen for instant mobile entry.
                      </p>
                    </div>
                  ) : (
                    <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                      {participants.slice(0, 32).map((p) => (
                        <div
                          key={p.participantId}
                          className="truncate rounded-2xl border border-slate-800 bg-[#080d1d] px-4 py-3 text-base font-semibold text-white"
                        >
                          {p.displayName}
                        </div>
                      ))}
                      {participants.length > 32 && (
                        <div className="flex items-center justify-center rounded-2xl border border-cyan-400/30 bg-cyan-500/10 px-4 py-3 font-mono text-sm font-bold text-cyan-200 tabular-nums">
                          +{participants.length - 32} more
                        </div>
                      )}
                    </div>
                  )}
                </section>
              </div>
            )}

            {/* STAGE 2: LIVE IN_PROGRESS */}
            {selectedMatch.engine.status === 'IN_PROGRESS' && (
              <>
                {selectedMatch.engine.gameType === 'TUG_OF_WAR' &&
                selectedMatch.engine.tugState ? (
                  <TugOfWarRope3D
                    tugState={selectedMatch.engine.tugState}
                    participants={participants}
                    matchStatus={selectedMatch.engine.status}
                    projectorScale
                  />
                ) : (
                  <div className="grid gap-8 lg:grid-cols-[1.25fr_0.75fr]">
                    <section className="surface-stage rounded-[2rem] p-8 sm:p-10">
                      {activeQuestion ? (
                        <>
                          <div className="flex items-center justify-between text-sm font-semibold text-cyan-300 tabular-nums">
                            <span>
                              Question {activeQuestion.questionIndex + 1} of{' '}
                              {selectedMatch.engine.questionCount}
                            </span>
                            <span>{activeQuestion.basePoints} base pts + speed bonus</span>
                          </div>
                          <h2 className="mt-4 font-display text-3xl font-extrabold leading-snug text-white sm:text-4xl">
                            {activeQuestion.prompt}
                          </h2>
                          <div className="mt-8 grid gap-4 sm:grid-cols-2">
                            {activeQuestion.options.map((opt) => (
                              <div
                                key={opt.optionId}
                                className="flex items-center gap-4 rounded-2xl border border-slate-700/90 bg-[#0b132b]/90 p-5"
                              >
                                <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-cyan-400/40 bg-cyan-500/15 font-mono text-lg font-black uppercase text-cyan-200">
                                  {opt.optionId}
                                </span>
                                <span className="text-xl font-semibold text-white">
                                  {opt.label}
                                </span>
                              </div>
                            ))}
                          </div>
                        </>
                      ) : (
                        <div className="flex min-h-[320px] flex-col items-center justify-center text-center">
                          <p className="font-display text-3xl font-bold text-white">
                            Round Ready
                          </p>
                          <p className="mt-2 text-base text-slate-400">
                            Press <strong>Next Question</strong> in the host dock below to broadcast
                            the next question to all students.
                          </p>
                        </div>
                      )}
                    </section>

                    <div>
                      <LeaderboardTable
                        entries={leaderboard}
                        maxRows={10}
                        title="Top 10 Live"
                        projectorScale
                      />
                    </div>
                  </div>
                )}
              </>
            )}

            {/* STAGE 3: PAUSED / INTERRUPTED */}
            {['PAUSED', 'INTERRUPTED'].includes(selectedMatch.engine.status) && (
              <section className="surface-stage rounded-[2rem] p-12 text-center">
                <PauseCircle className="mx-auto h-16 w-16 text-amber-300" />
                <h2 className="mt-5 font-display text-4xl font-black text-white">
                  {selectedMatch.engine.status === 'PAUSED'
                    ? 'Competition Paused'
                    : 'Competition Temporarily Interrupted'}
                </h2>
                <p className="mx-auto mt-3 max-w-xl text-lg text-slate-300">
                  Server timers are frozen safely. Players remain connected and will resume
                  automatically when the host continues the match.
                </p>
              </section>
            )}

            {/* STAGE 4: COMPLETED */}
            {selectedMatch.engine.status === 'COMPLETED' && (
              <div className="space-y-8">
                <section className="surface-stage rounded-[2rem] p-10 text-center">
                  <Crown className="mx-auto h-14 w-14 text-amber-300" />
                  <p className="mt-3 text-sm font-semibold text-amber-300">
                    Official Arena Results
                  </p>
                  <h2 className="mt-1 font-display text-4xl font-black text-white sm:text-5xl">
                    {selectedMatch.engine.gameType === 'TUG_OF_WAR' &&
                    selectedMatch.engine.tugState
                      ? selectedMatch.engine.tugState.leadingTeamId === 'TIE'
                        ? 'Exact Arena Tie'
                        : `Team ${selectedMatch.engine.tugState.leadingTeamId} Champions!`
                      : leaderboard[0]
                        ? `${leaderboard[0].displayName} Takes #1!`
                        : 'Competition Complete'}
                  </h2>
                </section>

                {selectedMatch.engine.tugState && (
                  <TugOfWarRope3D
                    tugState={selectedMatch.engine.tugState}
                    participants={participants}
                    matchStatus={selectedMatch.engine.status}
                    projectorScale
                  />
                )}

                {leaderboard.length > 0 && (
                  <LeaderboardTable
                    entries={leaderboard}
                    maxRows={10}
                    title="Final Championship Standings"
                    projectorScale
                  />
                )}
              </div>
            )}
          </div>
        )}
      </main>

      {/* Collapsible Bottom Host Control Dock */}
      {selectedMatch && availableCommands.length > 0 && (
        <aside className="sticky bottom-0 z-30 border-t border-slate-800/90 bg-[#050814]/92 backdrop-blur-xl">
          <div className="mx-auto max-w-[1600px] px-6 py-2.5 sm:px-10">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setDockOpen((v) => !v)}
                className="inline-flex items-center gap-2 text-xs font-semibold text-slate-300 hover:text-white"
              >
                {dockOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
                Host Stage Controls
              </button>

              {dockOpen && (
                <div className="flex flex-wrap items-center gap-2">
                  {availableCommands.map((ctrl) => (
                    <Button
                      key={ctrl.command}
                      size="sm"
                      variant={ctrl.variant}
                      disabled={busy}
                      onClick={() => void runHostCommand(ctrl.command)}
                    >
                      {ctrl.label}
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </aside>
      )}
    </div>
  );
}

export default ProjectorPage;
