import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock3,
  Crown,
  LogOut,
  PauseCircle,
  RefreshCw,
  ShieldCheck,
  Swords,
  Trophy,
  Users,
  Wifi,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { LeaderboardTable } from '../components/arena/LeaderboardTable';
import { TugOfWarRope3D } from '../components/arena/TugOfWarRope3D';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';
import { ConnectionStatus, type ConnectionHealthState } from '../components/ui/ConnectionStatus';
import { Input } from '../components/ui/Input';
import { MatchTypeBadge } from '../components/ui/StatusBadge';
import type {
  GameMode,
  GameType,
  JoinMatchResponse,
  MatchStatus,
  PublicMatchStatusResponse,
  ResultRevealPolicy,
} from '../contracts/api';
import type {
  LeaderboardEntry,
  PublicParticipant,
  PublicQuestion,
  ServerWsMessage,
  TugLiveState,
} from '../contracts/ws';
import { usePreferences } from '../hooks/usePreferences';
import { useRealtimeConnection } from '../hooks/useRealtimeConnection';
import { ApiClientError, NimbusApiClient } from '../lib/api-client';
import {
  formatDurationMs,
  formatMatchStatus,
  formatRevealPolicy,
  formatScoreMilli,
} from '../lib/match-rules';
import type { RealtimeCredential, RealtimeStatus } from '../lib/realtime-client';
import { serverClock } from '../lib/server-clock';
import { soundEffects } from '../lib/sound-effects';
import {
  clearStudentSession,
  loadStudentSession,
  saveStudentSession,
  type StoredStudentSession,
} from '../lib/student-session';

const createId = () => crypto.randomUUID();

interface AcceptedAnswerState {
  readonly questionId: string;
  readonly selectedOptionId: string;
  readonly isCorrect?: boolean;
  readonly scoreDeltaMilli?: number;
  readonly answerDurationMs: number;
}

function mapConnectionHealth(status: RealtimeStatus): ConnectionHealthState {
  switch (status) {
    case 'connected':
      return 'CONNECTED';
    case 'connecting':
      return 'CONNECTING';
    case 'reconnecting':
      return 'RECONNECTING';
    case 'closed':
      return 'OFFLINE';
    default:
      return 'READY';
  }
}

export function StudentArenaPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { soundEnabled } = usePreferences();
  const api = useMemo(() => new NimbusApiClient(), []);

  // Entry form state
  const initialMatchParam = searchParams.get('matchId')?.trim() ?? '';
  const [matchId, setMatchId] = useState(initialMatchParam);
  const [displayName, setDisplayName] = useState('');
  const [studentId, setStudentId] = useState('');
  const [teamId, setTeamId] = useState<'A' | 'B'>('A');
  const [previewMatch, setPreviewMatch] = useState<PublicMatchStatusResponse | null>(null);
  const [checkingMatch, setCheckingMatch] = useState(false);
  const [savedSession, setSavedSession] = useState<StoredStudentSession | null>(() =>
    initialMatchParam ? loadStudentSession(initialMatchParam) : null,
  );

  // Active session & live match state
  const [joined, setJoined] = useState<JoinMatchResponse | null>(null);
  const [credential, setCredential] = useState<RealtimeCredential | null>(null);
  const [matchTitle, setMatchTitle] = useState('');
  const [gameType, setGameType] = useState<GameType | null>(null);
  const [gameMode, setGameMode] = useState<GameMode>('COMPETITION');
  const [revealPolicy, setRevealPolicy] = useState<ResultRevealPolicy>('AFTER_ADMIN_PUBLISH');
  const [matchStatus, setMatchStatus] = useState<MatchStatus>('LOBBY');
  const [interruptedReason, setInterruptedReason] = useState<string | null>(null);
  const [participants, setParticipants] = useState<PublicParticipant[]>([]);
  const [myParticipant, setMyParticipant] = useState<PublicParticipant | null>(null);
  const [isReady, setIsReady] = useState(false);

  // Question & gameplay state
  const [question, setQuestion] = useState<PublicQuestion | null>(null);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [questionCount, setQuestionCount] = useState(0);
  const [tugStep, setTugStep] = useState(1);
  const [participantCompleted, setParticipantCompleted] = useState(false);
  const [deadlineAtMs, setDeadlineAtMs] = useState<number | null>(null);
  const [roundDurationSec, setRoundDurationSec] = useState<number>(60);
  const [nowMs, setNowMs] = useState(() => serverClock.now());
  const [selectedOption, setSelectedOption] = useState('');
  const [submittingAnswer, setSubmittingAnswer] = useState(false);
  const [accepted, setAccepted] = useState<AcceptedAnswerState | null>(null);
  const [lastFeedback, setLastFeedback] = useState<{
    readonly text: string;
    readonly tone: 'emerald' | 'rose' | 'cyan';
  } | null>(null);
  const [answerError, setAnswerError] = useState('');

  // Scoreboard & Tug state
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [tugState, setTugState] = useState<TugLiveState | null>(null);
  const [resultsPublished, setResultsPublished] = useState(false);

  // Form / UI feedback
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const lastTickSecRef = useRef<number | null>(null);
  const tugAdvanceTimerRef = useRef<number | null>(null);

  // Auto-lookup public status when matchId arrives via share link / QR
  useEffect(() => {
    const trimmed = matchId.trim();
    if (trimmed.length >= 4) {
      setSavedSession(loadStudentSession(trimmed));
    } else {
      setSavedSession(null);
      setPreviewMatch(null);
    }
  }, [matchId]);

  const lookupMatch = useCallback(
    async (targetId: string) => {
      const cleanId = targetId.trim();
      if (cleanId.length < 4) return null;
      setCheckingMatch(true);
      setError('');
      try {
        const status = await api.publicMatchStatus(cleanId);
        setPreviewMatch(status);
        return status;
      } catch (err) {
        setPreviewMatch(null);
        setError(err instanceof ApiClientError ? err.message : 'Match not found.');
        return null;
      } finally {
        setCheckingMatch(false);
      }
    },
    [api],
  );

  useEffect(() => {
    if (initialMatchParam.length >= 4 && !joined) {
      void lookupMatch(initialMatchParam);
    }
  }, [initialMatchParam, joined, lookupMatch]);

  // Clear pending Tug transition timeout on unmount
  useEffect(() => {
    return () => {
      if (tugAdvanceTimerRef.current !== null) {
        window.clearTimeout(tugAdvanceTimerRef.current);
      }
    };
  }, []);

  const handleWsMessage = useCallback(
    (msg: ServerWsMessage) => {
      if (msg.type === 'auth.validated' && joined) {
        saveStudentSession({
          matchId: joined.matchId,
          participantId: joined.participantId,
          displayName,
          teamId: joined.teamId,
          reconnectToken: msg.reconnectToken,
          reconnectTokenExpiresAtMs: msg.reconnectTokenExpiresAtMs,
        });
      }

      if (msg.type === 'lobby.snapshot') {
        setParticipants(msg.participants);
        setMatchStatus(msg.status);
        const me = msg.participants.find((p) => p.participantId === joined?.participantId);
        if (me) setMyParticipant(me);
      }

      if (msg.type === 'player.joined') {
        setParticipants((prev) => {
          const without = prev.filter((p) => p.participantId !== msg.participant.participantId);
          return [...without, msg.participant];
        });
      }

      if (msg.type === 'player.disconnected') {
        setParticipants((prev) =>
          prev.map((p) =>
            p.participantId === msg.participantId ? { ...p, connected: false } : p,
          ),
        );
      }

      if (msg.type === 'match.state') {
        setMatchStatus(msg.status);
        setQuestionIndex(msg.currentQuestionIndex);
        setInterruptedReason(msg.interruptedReason);
        setResultsPublished(msg.resultsPublished);
        if (msg.tugState) setTugState(msg.tugState);
        if (msg.status === 'COMPLETED') {
          soundEffects.victory(soundEnabled);
        }
      }

      if (msg.type === 'question.delivered') {
        if (tugAdvanceTimerRef.current !== null) {
          window.clearTimeout(tugAdvanceTimerRef.current);
          tugAdvanceTimerRef.current = null;
        }
        setQuestion(msg.question);
        setQuestionIndex(msg.question.questionIndex);
        setRoundDurationSec(msg.question.timeLimitSec);
        setDeadlineAtMs(msg.deadlineAtMs);
        setSelectedOption('');
        setSubmittingAnswer(false);
        setAccepted(null);
        setAnswerError('');
        setLastFeedback(null);
        setParticipantCompleted(false);
      }

      if (msg.type === 'timer.sync') {
        setDeadlineAtMs(msg.roundStatus === 'ACTIVE' ? msg.deadlineAtMs : null);
      }

      if (msg.type === 'answer.accepted') {
        setSubmittingAnswer(false);
        setAnswerError('');
        const nextAccepted: AcceptedAnswerState = {
          questionId: msg.questionId,
          selectedOptionId: msg.selectedOptionId,
          isCorrect: msg.isCorrect,
          scoreDeltaMilli: msg.scoreDeltaMilli,
          answerDurationMs: msg.answerDurationMs,
        };
        setAccepted(nextAccepted);
        setSelectedOption(msg.selectedOptionId);
        soundEffects.accepted(soundEnabled);

        if (msg.isCorrect === true) {
          const pts =
            msg.scoreDeltaMilli !== undefined ? ` (+${formatScoreMilli(msg.scoreDeltaMilli)} pts)` : '';
          setLastFeedback({ text: `Correct answer recorded${pts}.`, tone: 'emerald' });
        } else if (msg.isCorrect === false) {
          setLastFeedback({ text: 'Answer recorded by server.', tone: 'rose' });
        } else {
          setLastFeedback({ text: 'Answer locked in by server.', tone: 'cyan' });
        }

        // Tug of War: server delivers the next shuffled question or completion flag on answer.accepted!
        if (msg.participantCompleted) {
          tugAdvanceTimerRef.current = window.setTimeout(() => {
            setParticipantCompleted(true);
            setQuestion(null);
            setAccepted(null);
            setDeadlineAtMs(null);
          }, 650);
        } else if (msg.nextQuestion) {
          const upcoming = msg.nextQuestion;
          tugAdvanceTimerRef.current = window.setTimeout(() => {
            setQuestion(upcoming);
            setQuestionIndex(upcoming.questionIndex);
            setTugStep((s) => s + 1);
            setRoundDurationSec(upcoming.timeLimitSec);
            setDeadlineAtMs(msg.acceptedAtMs + upcoming.timeLimitSec * 1000);
            setSelectedOption('');
            setAccepted(null);
            setAnswerError('');
          }, 550);
        }
      }

      if (msg.type === 'answer.rejected') {
        setSubmittingAnswer(false);
        setAnswerError(msg.message);
        soundEffects.rejected(soundEnabled);
      }

      if (msg.type === 'leaderboard.updated') {
        setLeaderboard(msg.entries);
        if (msg.tugState) setTugState(msg.tugState);
        const me = msg.entries.find((e) => e.participantId === joined?.participantId);
        if (me) setMyParticipant(me);
      }

      if (msg.type === 'reconnect.snapshot') {
        setMatchStatus(msg.matchStatus);
        setInterruptedReason(msg.interruptedReason);
        setResultsPublished(msg.resultsPublished);
        setQuestion(msg.currentQuestion);
        setLeaderboard(msg.leaderboard);
        if (msg.tugState) setTugState(msg.tugState);
        if (msg.myParticipant) setMyParticipant(msg.myParticipant);
        if (msg.currentQuestion) {
          setQuestionIndex(msg.currentQuestion.questionIndex);
          setRoundDurationSec(msg.currentQuestion.timeLimitSec);
          setParticipantCompleted(false);
        } else if (msg.matchStatus === 'IN_PROGRESS' && gameType === 'TUG_OF_WAR') {
          setParticipantCompleted(true);
        }
        if (msg.activeRound) {
          setDeadlineAtMs(
            msg.activeRound.roundStatus === 'ACTIVE' ? msg.activeRound.deadlineAtMs : null,
          );
        } else {
          setDeadlineAtMs(null);
        }
        if (msg.myAcceptedAnswerForActiveRound) {
          setAccepted({
            questionId: msg.myAcceptedAnswerForActiveRound.questionId,
            selectedOptionId: msg.myAcceptedAnswerForActiveRound.selectedOptionId,
            isCorrect: msg.myAcceptedAnswerForActiveRound.isCorrect,
            scoreDeltaMilli: msg.myAcceptedAnswerForActiveRound.scoreDeltaMilli,
            answerDurationMs: msg.myAcceptedAnswerForActiveRound.answerDurationMs,
          });
          setSelectedOption(msg.myAcceptedAnswerForActiveRound.selectedOptionId);
        } else {
          setAccepted(null);
          setSelectedOption('');
        }
      }
    },
    [displayName, gameType, joined, soundEnabled],
  );

  const realtime = useRealtimeConnection({
    matchId: joined?.matchId ?? null,
    credential,
    onMessage: handleWsMessage,
    onCredential: setCredential,
  });

  // Server-clock synced countdown ticker (200ms cadence for smooth bar & exact seconds)
  useEffect(() => {
    const id = window.setInterval(() => {
      setNowMs(serverClock.now());
    }, 200);
    return () => window.clearInterval(id);
  }, []);

  const remainingMs = deadlineAtMs !== null ? Math.max(0, deadlineAtMs - nowMs) : null;
  const remainingSec = remainingMs !== null ? Math.ceil(remainingMs / 1000) : null;

  // Subtle countdown tick cue in final 5 seconds when active and unanswered
  useEffect(() => {
    if (
      matchStatus === 'IN_PROGRESS' &&
      question &&
      !accepted &&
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
  }, [accepted, matchStatus, question, remainingSec, soundEnabled]);

  // Best-effort visibility change logging — NEVER auto-submits answers (AGENTS.md)
  useEffect(() => {
    if (!joined) return;
    const onVisibility = () => {
      realtime.send({
        protocolVersion: '1.0',
        messageId: createId(),
        matchId: joined.matchId,
        type: 'player.visibility',
        state: document.visibilityState === 'hidden' ? 'HIDDEN' : 'VISIBLE',
      });
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [joined, realtime]);

  const submitAnswer = useCallback(
    (optionId: string) => {
      if (
        !joined ||
        !question ||
        accepted ||
        submittingAnswer ||
        matchStatus !== 'IN_PROGRESS' ||
        realtime.status !== 'connected'
      ) {
        return;
      }
      if (deadlineAtMs !== null && serverClock.remainingMs(deadlineAtMs) === 0) {
        setAnswerError('The question deadline has passed.');
        return;
      }
      soundEffects.select(soundEnabled);
      setSelectedOption(optionId);
      setSubmittingAnswer(true);
      setAnswerError('');
      const sent = realtime.send({
        protocolVersion: '1.0',
        messageId: createId(),
        matchId: joined.matchId,
        type: 'player.answer',
        questionId: question.questionId,
        selectedOptionId: optionId,
        idempotencyKey: createId(),
      });
      if (!sent) {
        setSubmittingAnswer(false);
        setAnswerError('Answer could not be transmitted. Check your connection and try again.');
      }
    },
    [accepted, deadlineAtMs, joined, matchStatus, question, realtime, soundEnabled, submittingAnswer],
  );

  // Keyboard shortcuts (1–8) for desktop accessibility during live questions
  useEffect(() => {
    if (!question || matchStatus !== 'IN_PROGRESS' || accepted || submittingAnswer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      const idx = Number(e.key) - 1;
      if (Number.isInteger(idx) && idx >= 0 && idx < question.options.length) {
        e.preventDefault();
        submitAnswer(question.options[idx].optionId);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [accepted, matchStatus, question, submitAnswer, submittingAnswer]);

  async function handleJoin(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    const cleanMatchId = matchId.trim();
    const cleanName = displayName.trim();

    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(cleanMatchId)) {
      setError('Enter a valid match code (4–64 letters, numbers, hyphens, or underscores).');
      return;
    }
    if (!cleanName) {
      setError('Enter your display name.');
      return;
    }
    if (!/^\d{7}$/.test(studentId)) {
      setError('Student ID must be exactly 7 numeric digits.');
      return;
    }

    setBusy(true);
    try {
      const status = await api.publicMatchStatus(cleanMatchId);
      setPreviewMatch(status);
      setMatchTitle(status.title);
      setGameType(status.gameType);
      setGameMode(status.mode);
      setRevealPolicy(status.resultRevealPolicy);
      setQuestionCount(status.questionCount);
      setResultsPublished(status.resultsPublished);

      if (status.status !== 'LOBBY' && status.status !== 'CREATED') {
        throw new Error(
          `This match is currently ${formatMatchStatus(status.status).toLowerCase()} and is not accepting new registrations.`,
        );
      }

      const response = await api.joinMatch(cleanMatchId, {
        displayName: cleanName,
        studentId,
        ...(status.gameType === 'TUG_OF_WAR' ? { teamId } : {}),
      });

      saveStudentSession({
        matchId: response.matchId,
        participantId: response.participantId,
        displayName: cleanName,
        teamId: response.teamId,
        reconnectToken: response.reconnectToken,
        reconnectTokenExpiresAtMs: response.reconnectTokenExpiresAtMs,
      });

      setSearchParams({ matchId: response.matchId }, { replace: true });
      setJoined(response);
      setCredential({ type: 'session', token: response.sessionToken });
      setMatchStatus(status.status);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Could not join this match.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleResumeSavedSession() {
    if (!savedSession) return;
    setBusy(true);
    setError('');
    try {
      const status = await api.publicMatchStatus(savedSession.matchId);
      const reconnected = await api.reconnectMatch(
        savedSession.matchId,
        savedSession.reconnectToken,
      );
      setMatchTitle(status.title);
      setGameType(status.gameType);
      setGameMode(status.mode);
      setRevealPolicy(status.resultRevealPolicy);
      setQuestionCount(status.questionCount);
      setDisplayName(savedSession.displayName);
      setMatchStatus(status.status);
      setResultsPublished(status.resultsPublished);
      saveStudentSession({
        matchId: reconnected.matchId,
        participantId: reconnected.participantId,
        displayName: savedSession.displayName,
        teamId: reconnected.teamId,
        reconnectToken: reconnected.reconnectToken,
        reconnectTokenExpiresAtMs: reconnected.reconnectTokenExpiresAtMs,
      });
      setJoined(reconnected);
      setCredential({ type: 'session', token: reconnected.sessionToken });
    } catch (err) {
      clearStudentSession(savedSession.matchId);
      setSavedSession(null);
      setError(
        err instanceof ApiClientError
          ? `Session expired or revoked: ${err.message}`
          : 'Could not resume your previous session. Please join again if the lobby is open.',
      );
    } finally {
      setBusy(false);
    }
  }

  function toggleReady() {
    if (!joined || realtime.status !== 'connected') return;
    const nextReady = !isReady;
    const sent = realtime.send({
      protocolVersion: '1.0',
      messageId: createId(),
      matchId: joined.matchId,
      type: 'player.ready',
      ready: nextReady,
    });
    if (sent) {
      setIsReady(nextReady);
      soundEffects.select(soundEnabled);
    }
  }

  function leaveArena() {
    realtime.disconnect();
    if (joined) clearStudentSession(joined.matchId);
    setJoined(null);
    setCredential(null);
    setQuestion(null);
    setAccepted(null);
    setLeaderboard([]);
    setParticipants([]);
    setTugState(null);
    setMyParticipant(null);
    setIsReady(false);
    setParticipantCompleted(false);
    setLastFeedback(null);
  }

  const myRank = leaderboard.find((e) => e.participantId === joined?.participantId);
  const timerPercent =
    remainingMs !== null && roundDurationSec > 0
      ? Math.max(0, Math.min(100, (remainingMs / (roundDurationSec * 1000)) * 100))
      : 0;
  const isTimerUrgent = remainingSec !== null && remainingSec <= 10;

  return (
    <AppShell>
      <div className="mx-auto max-w-5xl">
        <div className="mb-6 flex items-center justify-between gap-4">
          <Link
            to="/"
            className="inline-flex items-center gap-2 text-xs font-semibold text-slate-400 transition-colors hover:text-cyan-200"
          >
            <ArrowLeft className="h-4 w-4" />
            Back to overview
          </Link>
          {joined ? <ConnectionStatus state={mapConnectionHealth(realtime.status)} /> : null}
        </div>

        {!joined ? (
          <div className="surface-panel grid overflow-hidden rounded-3xl lg:grid-cols-[0.86fr_1.14fr]">
            {/* Left Gateway Visual Panel */}
            <aside className="relative hidden flex-col justify-between overflow-hidden border-r border-slate-800/80 bg-gradient-to-br from-[#0c1b36] via-[#080d1e] to-[#151133] p-9 lg:flex">
              <div className="relative z-10">
                <p className="text-xs font-semibold text-cyan-300">Student Arena Gateway</p>
                <h1 className="mt-4 font-display text-4xl font-black leading-tight text-white">
                  Enter the live
                  <br />
                  <span className="arena-title-accent">competition.</span>
                </h1>
                <p className="mt-4 max-w-xs text-sm leading-relaxed text-slate-300">
                  No student account needed. Join directly with your host&apos;s match code and
                  7-digit Student ID.
                </p>

                {previewMatch ? (
                  <div className="mt-8 rounded-2xl border border-cyan-400/30 bg-[#070c1b]/85 p-5">
                    <MatchTypeBadge gameType={previewMatch.gameType} mode={previewMatch.mode} />
                    <p className="mt-2 font-display text-lg font-bold text-white">
                      {previewMatch.title}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-400">
                      <span>Status: {formatMatchStatus(previewMatch.status)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{previewMatch.questionCount} questions</span>
                    </div>
                  </div>
                ) : null}
              </div>

              <div className="relative z-10 space-y-3 border-t border-slate-800/80 pt-6 text-xs text-slate-400">
                <p className="flex items-center gap-2.5">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-300" />
                  Match-scoped session with duplicate Student ID protection
                </p>
                <p className="flex items-center gap-2.5">
                  <Wifi className="h-4 w-4 shrink-0 text-cyan-300" />
                  Automatic WebSocket reconnect with full state restoration
                </p>
                <p className="flex items-center gap-2.5">
                  <Clock3 className="h-4 w-4 shrink-0 text-amber-300" />
                  Authoritative server timers and tie-break scoring
                </p>
              </div>
            </aside>

            {/* Right Join Form */}
            <div className="p-6 sm:p-10">
              <p className="text-xs font-semibold text-cyan-300">NIMBUS · Participant Entry</p>
              <h2 className="mt-2 font-display text-2xl font-extrabold text-white sm:text-3xl">
                Join a match
              </h2>
              <p className="mt-2 text-sm text-slate-400">
                Enter the match code from the projector or host screen.
              </p>

              {savedSession ? (
                <div className="mt-6 rounded-2xl border border-emerald-400/35 bg-emerald-500/10 p-4">
                  <p className="text-sm font-semibold text-emerald-100">
                    Active session found for {savedSession.displayName}
                  </p>
                  <p className="mt-1 text-xs text-emerald-200/80">
                    Match <span className="font-mono">{savedSession.matchId}</span>
                    {savedSession.teamId ? ` · Team ${savedSession.teamId}` : ''}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      variant="emerald"
                      loading={busy}
                      onClick={() => void handleResumeSavedSession()}
                      leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                    >
                      Reconnect to match
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        clearStudentSession(savedSession.matchId);
                        setSavedSession(null);
                      }}
                    >
                      Dismiss
                    </Button>
                  </div>
                </div>
              ) : null}

              <form onSubmit={handleJoin} className="mt-7 space-y-5">
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <Input
                      label="Match code"
                      placeholder="e.g. m_a1b2c3d4"
                      value={matchId}
                      onChange={(e) => setMatchId(e.target.value.trim())}
                      required
                      minLength={4}
                      maxLength={64}
                    />
                  </div>
                  <Button
                    variant="secondary"
                    size="md"
                    loading={checkingMatch}
                    disabled={matchId.trim().length < 4}
                    onClick={() => void lookupMatch(matchId)}
                  >
                    Check
                  </Button>
                </div>

                {previewMatch ? (
                  <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/8 px-4 py-3 text-xs text-slate-200 lg:hidden">
                    <p className="font-semibold text-white">{previewMatch.title}</p>
                    <p className="mt-1 text-slate-400">
                      {previewMatch.gameType === 'TUG_OF_WAR' ? 'Tug of War' : 'Live Quiz'} ·{' '}
                      {formatMatchStatus(previewMatch.status)} · {previewMatch.questionCount}{' '}
                      questions
                    </p>
                  </div>
                ) : null}

                <Input
                  label="Display name"
                  placeholder="Name shown on the arena leaderboard"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  required
                  maxLength={48}
                />

                <Input
                  label="7-digit Student ID"
                  placeholder="2100001"
                  value={studentId}
                  onChange={(e) => setStudentId(e.target.value.replace(/\D/g, '').slice(0, 7))}
                  required
                  inputMode="numeric"
                  pattern="\d{7}"
                  maxLength={7}
                  hint="Exactly 7 numeric digits. Never shown to other students."
                />

                {(!previewMatch || previewMatch.gameType === 'TUG_OF_WAR') && (
                  <div>
                    <p className="mb-2 text-xs font-semibold text-slate-300">
                      Team selection{' '}
                      <span className="font-normal text-slate-400">
                        {previewMatch?.gameType === 'TUG_OF_WAR'
                          ? '(Required for Tug of War · max 5 per team)'
                          : '(Used when joining Tug of War)'}
                      </span>
                    </p>
                    <div className="grid grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => setTeamId('A')}
                        aria-pressed={teamId === 'A'}
                        className={[
                          'min-h-12 rounded-xl border px-4 text-sm font-bold transition-colors',
                          teamId === 'A'
                            ? 'border-cyan-400/70 bg-cyan-400/15 text-cyan-100'
                            : 'border-slate-700/80 bg-[#070c1b] text-slate-400 hover:border-slate-600 hover:text-slate-200',
                        ].join(' ')}
                      >
                        Team A
                      </button>
                      <button
                        type="button"
                        onClick={() => setTeamId('B')}
                        aria-pressed={teamId === 'B'}
                        className={[
                          'min-h-12 rounded-xl border px-4 text-sm font-bold transition-colors',
                          teamId === 'B'
                            ? 'border-amber-400/70 bg-amber-400/15 text-amber-100'
                            : 'border-slate-700/80 bg-[#070c1b] text-slate-400 hover:border-slate-600 hover:text-slate-200',
                        ].join(' ')}
                      >
                        Team B
                      </button>
                    </div>
                  </div>
                )}

                {error ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-200"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                ) : null}

                <Button
                  type="submit"
                  size="lg"
                  fullWidth
                  loading={busy}
                  rightIcon={<ArrowRight className="h-4 w-4" />}
                >
                  Enter Waiting Room
                </Button>
              </form>
            </div>
          </div>
        ) : (
          /* ================= ACTIVE PARTICIPANT ARENA ================= */
          <div className="space-y-6">
            {/* Match Context Header */}
            <section className="surface-panel flex flex-wrap items-center justify-between gap-4 rounded-3xl px-5 py-5 sm:px-7">
              <div className="min-w-0">
                {gameType ? <MatchTypeBadge gameType={gameType} mode={gameMode} /> : null}
                <h1 className="mt-1.5 truncate font-display text-2xl font-extrabold text-white sm:text-3xl">
                  {matchTitle}
                </h1>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
                  <span className="font-semibold text-slate-200">{displayName}</span>
                  {joined.teamId ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className={joined.teamId === 'A' ? 'font-semibold text-cyan-300' : 'font-semibold text-amber-300'}>
                        Team {joined.teamId}
                      </span>
                    </>
                  ) : null}
                  <span aria-hidden="true">·</span>
                  <span className="font-mono">{joined.matchId}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatRevealPolicy(revealPolicy)}</span>
                </div>
              </div>

              <div className="flex items-center gap-3">
                <div className="text-right font-mono tabular-nums">
                  <p className="text-[11px] text-slate-400">Status</p>
                  <p className="text-sm font-bold text-white">{formatMatchStatus(matchStatus)}</p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={leaveArena}
                  leftIcon={<LogOut className="h-4 w-4" />}
                >
                  Leave
                </Button>
              </div>
            </section>

            {/* Reconnection Alert Banner */}
            {realtime.status === 'reconnecting' || realtime.status === 'closed' ? (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/35 bg-amber-500/10 px-5 py-3.5 text-sm text-amber-100"
              >
                <span>
                  {realtime.status === 'reconnecting'
                    ? 'Connection interrupted — reconnecting automatically and syncing server state…'
                    : 'Disconnected from match server. Your progress is preserved on the server.'}
                </span>
              </div>
            ) : null}

            {/* WAITING ROOM STATE */}
            {matchStatus === 'LOBBY' || matchStatus === 'CREATED' ? (
              <section className="surface-panel rounded-3xl p-6 sm:p-9">
                <div className="mx-auto max-w-xl text-center">
                  <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-cyan-400/30 bg-cyan-400/12 text-cyan-300">
                    {gameType === 'TUG_OF_WAR' ? (
                      <Swords className="h-7 w-7" />
                    ) : (
                      <Users className="h-7 w-7" />
                    )}
                  </div>
                  <h2 className="mt-5 font-display text-2xl font-extrabold text-white sm:text-3xl">
                    You&apos;re in the waiting room
                  </h2>
                  <p className="mt-2.5 text-sm leading-relaxed text-slate-300">
                    Keep this screen open. The host starts the competition manually once everyone is
                    ready.
                  </p>

                  <div className="mt-6 flex flex-wrap items-center justify-center gap-6 text-xs text-slate-400 tabular-nums">
                    <span>
                      Connected players:{' '}
                      <strong className="text-white">{Math.max(participants.length, 1)}</strong>
                    </span>
                    <span>
                      Questions: <strong className="text-white">{questionCount}</strong>
                    </span>
                  </div>

                  <div className="mt-7 flex justify-center">
                    <Button
                      size="lg"
                      variant={isReady ? 'emerald' : 'primary'}
                      disabled={realtime.status !== 'connected'}
                      onClick={toggleReady}
                      leftIcon={<CheckCircle2 className="h-4 w-4" />}
                    >
                      {isReady ? 'Ready confirmed' : "I'm ready"}
                    </Button>
                  </div>
                </div>

                {/* Live Lobby Roster */}
                {participants.length > 0 && (
                  <div className="mt-8 border-t border-slate-800/80 pt-6">
                    <p className="mb-3 text-xs font-semibold text-slate-400">
                      Participants in waiting room ({participants.length})
                    </p>
                    <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
                      {participants.map((p) => (
                        <div
                          key={p.participantId}
                          className={[
                            'flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs',
                            p.participantId === joined.participantId
                              ? 'border-cyan-400/45 bg-cyan-400/10 text-white'
                              : 'border-slate-800 bg-[#080d1d] text-slate-300',
                          ].join(' ')}
                        >
                          <span className="truncate font-medium">
                            {p.displayName}
                            {p.participantId === joined.participantId ? ' (You)' : ''}
                          </span>
                          <span className="ml-2 shrink-0 text-[11px] font-semibold">
                            {p.teamId ? (
                              <span className={p.teamId === 'A' ? 'text-cyan-300' : 'text-amber-300'}>
                                Team {p.teamId}
                              </span>
                            ) : p.connected ? (
                              <span className="text-emerald-300">Online</span>
                            ) : (
                              <span className="text-slate-500">Offline</span>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </section>
            ) : (
              /* ================= LIVE / PAUSED / COMPLETED ARENA ================= */
              <div className="space-y-6">
                {/* Compact Telemetry Strip */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <StatTile
                    label={gameType === 'TUG_OF_WAR' ? 'Your progress' : 'Question'}
                    value={
                      questionCount
                        ? `${Math.min(
                            gameType === 'TUG_OF_WAR' ? tugStep : questionIndex + 1,
                            questionCount,
                          )} / ${questionCount}`
                        : '—'
                    }
                  />
                  <StatTile
                    label="My rank"
                    value={myRank ? `#${myRank.rank}` : '—'}
                  />
                  <StatTile
                    label="My score"
                    value={
                      myParticipant?.scoreMilli !== null && myParticipant?.scoreMilli !== undefined
                        ? `${formatScoreMilli(myParticipant.scoreMilli)} pts`
                        : 'Pending'
                    }
                  />
                  <StatTile
                    label="Answer time"
                    value={formatDurationMs(myParticipant?.totalAnswerTimeMs)}
                  />
                </div>

                {/* Server-Driven 3D Tug of War Arena */}
                {gameType === 'TUG_OF_WAR' && tugState ? (
                  <TugOfWarRope3D
                    tugState={tugState}
                    participants={participants}
                    myParticipantId={joined.participantId}
                    matchStatus={matchStatus}
                  />
                ) : null}

                {/* ACTIVE QUESTION PANEL */}
                {matchStatus === 'IN_PROGRESS' && question && !participantCompleted ? (
                  <section
                    aria-label="Active question"
                    className="surface-panel overflow-hidden rounded-3xl"
                  >
                    {/* Authoritative Countdown Progress Bar */}
                    {remainingSec !== null ? (
                      <div className="h-1.5 w-full bg-slate-800/90">
                        <div
                          className={[
                            'h-full transition-all duration-200',
                            isTimerUrgent ? 'bg-rose-400' : 'bg-cyan-400',
                          ].join(' ')}
                          style={{ width: `${timerPercent}%` }}
                        />
                      </div>
                    ) : null}

                    <div className="p-5 sm:p-8">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2.5 text-xs font-semibold text-cyan-300">
                          <span>
                            Question{' '}
                            {gameType === 'TUG_OF_WAR' ? tugStep : question.questionIndex + 1}
                          </span>
                          <span aria-hidden="true" className="text-slate-600">
                            ·
                          </span>
                          <span className="text-slate-400">
                            {question.basePoints} base pts
                            {gameType === 'LIVE_QUIZ' && gameMode === 'COMPETITION'
                              ? ' + speed bonus'
                              : ''}
                          </span>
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

                      <h2 className="mt-6 font-display text-xl font-bold leading-snug text-white sm:text-2xl lg:text-3xl">
                        {question.prompt}
                      </h2>

                      <div className="mt-7 grid gap-3.5 sm:grid-cols-2">
                        {question.options.map((opt, idx) => {
                          const isSelected = selectedOption === opt.optionId;
                          const isLocked = Boolean(accepted);
                          const tileTone =
                            isSelected && accepted?.isCorrect === true
                              ? 'answer-tile-correct text-emerald-50'
                              : isSelected && accepted?.isCorrect === false
                                ? 'answer-tile-wrong text-rose-50'
                                : isSelected
                                  ? 'answer-tile-selected text-cyan-50'
                                  : 'text-slate-100';

                          return (
                            <button
                              key={opt.optionId}
                              type="button"
                              disabled={
                                isLocked ||
                                submittingAnswer ||
                                remainingSec === 0 ||
                                realtime.status !== 'connected'
                              }
                              onClick={() => submitAnswer(opt.optionId)}
                              className={[
                                'answer-tile flex min-h-16 items-center gap-4 px-4 py-4 text-left text-sm font-semibold sm:text-base',
                                'disabled:cursor-not-allowed disabled:opacity-65',
                                tileTone,
                              ].join(' ')}
                            >
                              <span
                                className={[
                                  'grid h-9 w-9 shrink-0 place-items-center rounded-xl font-mono text-sm font-bold',
                                  isSelected
                                    ? 'bg-cyan-400 text-slate-950'
                                    : 'bg-slate-800/90 text-slate-300',
                                ].join(' ')}
                              >
                                {String.fromCharCode(65 + idx)}
                              </span>
                              <span className="leading-snug">{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      {/* Submission / Acceptance Feedback */}
                      <div className="mt-6">
                        {submittingAnswer ? (
                          <p role="status" className="text-xs font-medium text-cyan-200">
                            Submitting answer to server…
                          </p>
                        ) : accepted && lastFeedback ? (
                          <div
                            role="status"
                            className={[
                              'flex flex-wrap items-center justify-between gap-2 rounded-xl border px-4 py-3 text-sm',
                              lastFeedback.tone === 'emerald'
                                ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-100'
                                : lastFeedback.tone === 'rose'
                                  ? 'border-rose-400/35 bg-rose-500/12 text-rose-100'
                                  : 'border-cyan-400/35 bg-cyan-500/12 text-cyan-100',
                            ].join(' ')}
                          >
                            <span className="inline-flex items-center gap-2 font-medium">
                              <CheckCircle2 className="h-4 w-4 shrink-0" />
                              {lastFeedback.text}
                            </span>
                            <span className="font-mono text-xs opacity-80 tabular-nums">
                              {formatDurationMs(accepted.answerDurationMs)}
                            </span>
                          </div>
                        ) : (
                          <p className="text-xs text-slate-400">
                            Select one option (or press keys 1–{question.options.length}). Answers
                            lock once acknowledged by the server.
                          </p>
                        )}

                        {answerError ? (
                          <p
                            role="alert"
                            className="mt-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
                          >
                            {answerError}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  </section>
                ) : (
                  /* NON-ACTIVE / WAITING / PAUSED / COMPLETED PANEL */
                  <section className="surface-panel rounded-3xl p-8 text-center sm:p-10">
                    <div className="mx-auto grid h-14 w-14 place-items-center rounded-2xl border border-slate-700/80 bg-arena-elevated text-amber-300">
                      {matchStatus === 'COMPLETED' ? (
                        <Crown className="h-7 w-7" />
                      ) : matchStatus === 'PAUSED' ? (
                        <PauseCircle className="h-7 w-7" />
                      ) : (
                        <Trophy className="h-7 w-7" />
                      )}
                    </div>
                    <h2 className="mt-4 font-display text-2xl font-extrabold text-white">
                      {matchStatus === 'COMPLETED'
                        ? 'Competition completed'
                        : matchStatus === 'CANCELLED'
                          ? 'Competition cancelled'
                          : matchStatus === 'PAUSED'
                            ? 'Competition paused by host'
                            : matchStatus === 'INTERRUPTED'
                              ? 'Match paused for recovery'
                              : participantCompleted
                                ? 'All questions completed'
                                : 'Waiting for next question'}
                    </h2>
                    <p className="mx-auto mt-2.5 max-w-md text-sm leading-relaxed text-slate-300">
                      {matchStatus === 'COMPLETED'
                        ? resultsPublished
                          ? 'Official results have been published by the host.'
                          : 'Your answers are saved. The host will publish official results shortly.'
                        : matchStatus === 'INTERRUPTED'
                          ? interruptedReason ||
                            'The host is reviewing the round state and will resume or advance shortly.'
                          : participantCompleted
                            ? 'You have finished your entire question queue. Watch the live Tug of War arena as remaining teammates finish.'
                            : 'Stay connected. The host controls when the next question opens.'}
                    </p>
                  </section>
                )}

                {/* Live / Final Leaderboard */}
                {leaderboard.length > 0 ? (
                  <LeaderboardTable
                    entries={leaderboard}
                    myParticipantId={joined.participantId}
                    title={matchStatus === 'COMPLETED' ? 'Final Standings' : 'Live Standings'}
                  />
                ) : null}
              </div>
            )}

            {realtime.error ? (
              <div
                role="alert"
                className="flex items-center gap-2.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200"
              >
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{realtime.error}</span>
              </div>
            ) : null}
          </div>
        )}
      </div>
    </AppShell>
  );
}

function StatTile({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="surface-panel rounded-2xl px-4 py-3.5">
      <p className="text-xs text-slate-400">{label}</p>
      <p className="mt-1.5 font-mono text-lg font-bold text-white tabular-nums">{value}</p>
    </div>
  );
}
