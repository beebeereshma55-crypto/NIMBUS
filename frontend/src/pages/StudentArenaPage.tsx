import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Crown,
  LogOut,
  PauseCircle,
  Swords,
  Trophy,
  Users,
} from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { LeaderboardTable } from '../components/arena/LeaderboardTable';
import { ParticipantEntryView } from '../components/arena/ParticipantEntryView';
import { StudentQuestionTimerHeader } from '../components/arena/QuestionCountdown';
import { TugOfWarRope3D } from '../components/arena/TugOfWarRope3D';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';
import { ConnectionStatus, type ConnectionHealthState } from '../components/ui/ConnectionStatus';
import { MatchTypeBadge } from '../components/ui/StatusBadge';
import type {
  GameMode,
  GameType,
  JoinMatchResponse,
  MatchStatus,
  ParticipantMyResultsResponse,
  PublicMatchStatusResponse,
  ResultRevealPolicy,
} from '../contracts/api';
import type {
  LeaderboardEntry,
  PublicParticipant,
  PublicQuestion,
  ServerReconnectSnapshot,
  ServerWsMessage,
  TugLiveState,
} from '../contracts/ws';
import { usePreferences } from '../hooks/usePreferences';
import { useRealtimeConnection } from '../hooks/useRealtimeConnection';
import { ApiClientError, NimbusApiClient } from '../lib/api-client';
import {
  canStudentChangeAnswer,
  formatDurationMs,
  formatMatchStatus,
  formatRevealPolicy,
  formatScoreMilli,
} from '../lib/match-rules';
import {
  resolveEffectiveEntryMode,
  resolveInitialEntryIntent,
  shouldPromptForTeamSelectionBeforeJoin,
  type ParticipantEntryIntent,
} from '../lib/participant-entry';
import type { FatalWsAuthError, RealtimeCredential, RealtimeStatus } from '../lib/realtime-client';
import { serverClock } from '../lib/server-clock';
import { soundEffects } from '../lib/sound-effects';
import {
  clearStudentSession,
  loadStudentSessionWithStatus,
  mapReconnectResponseToStudentSession,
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
  const { soundEnabled, reducedMotion } = usePreferences();
  const api = useMemo(() => new NimbusApiClient(), []);

  // Entry form state
  const initialMatchParam = searchParams.get('matchId')?.trim() ?? '';
  const initialSessionLookup = useMemo(
    () => (initialMatchParam ? loadStudentSessionWithStatus(initialMatchParam) : { status: 'missing' as const }),
    // Run once for initial mount URL param
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [matchId, setMatchId] = useState(initialMatchParam);
  const [displayName, setDisplayName] = useState('');
  const [studentId, setStudentId] = useState('');
  const [teamId, setTeamId] = useState<'A' | 'B'>('A');
  const [previewMatch, setPreviewMatch] = useState<PublicMatchStatusResponse | null>(null);
  const [checkingMatch, setCheckingMatch] = useState(false);
  const [savedSession, setSavedSession] = useState<StoredStudentSession | null>(
    initialSessionLookup.status === 'valid' ? initialSessionLookup.session : null,
  );

  // Active session & live match state
  const [joined, setJoined] = useState<JoinMatchResponse | null>(null);
  const [credential, setCredential] = useState<RealtimeCredential | null>(null);
  const [matchTitle, setMatchTitle] = useState('');
  const [gameType, setGameType] = useState<GameType | null>(null);
  const [gameMode, setGameMode] = useState<GameMode>('COMPETITION');
  const [serverAllowAnswerChange, setServerAllowAnswerChange] = useState<boolean | undefined>(
    undefined,
  );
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
  const [isDeadlineExpired, setIsDeadlineExpired] = useState(false);
  const [selectedOption, setSelectedOption] = useState('');
  const [blankAnswerText, setBlankAnswerText] = useState('');
  const [submittingAnswer, setSubmittingAnswer] = useState(false);
  const [accepted, setAccepted] = useState<AcceptedAnswerState | null>(null);
  const [lastFeedback, setLastFeedback] = useState<{
    readonly text: string;
    readonly tone: 'emerald' | 'rose' | 'cyan';
  } | null>(null);
  const [answerError, setAnswerError] = useState('');

  // Scoreboard, Tug & Post-Match Review state
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [tugState, setTugState] = useState<TugLiveState | null>(null);
  const [resultsPublished, setResultsPublished] = useState(false);
  const [myDetailedResults, setMyDetailedResults] =
    useState<ParticipantMyResultsResponse | null>(null);
  const [loadingMyResults, setLoadingMyResults] = useState(false);

  // Form / UI feedback
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(
    initialSessionLookup.status === 'expired'
      ? 'Your previous session for this match expired. Join again if the waiting room is open.'
      : '',
  );
  const [fatalSessionBanner, setFatalSessionBanner] = useState<string | null>(null);
  const [teamPromptNotice, setTeamPromptNotice] = useState('');

  const entryIntent = useMemo(
    () => resolveInitialEntryIntent(searchParams),
    [searchParams],
  );
  const effectiveEntryMode = useMemo(
    () => resolveEffectiveEntryMode(entryIntent, previewMatch),
    [entryIntent, previewMatch],
  );

  const handleSelectEntryMode = useCallback(
    (nextMode: ParticipantEntryIntent) => {
      setError('');
      setTeamPromptNotice('');
      const nextParams = new URLSearchParams(searchParams);
      nextParams.set('entry', nextMode);

      const previewConflicts =
        (nextMode === 'arena' && previewMatch?.gameType === 'TUG_OF_WAR') ||
        (nextMode === 'team' && previewMatch?.gameType === 'LIVE_QUIZ');
      if (previewConflicts) {
        setPreviewMatch(null);
        setMatchId('');
        nextParams.delete('matchId');
      }
      setSearchParams(nextParams, { replace: true });
    },
    [previewMatch, searchParams, setSearchParams],
  );

  const tugAdvanceTimerRef = useRef<number | null>(null);
  const autoResumeAttemptedRef = useRef(false);

  // Lookup stored session when matchId changes in entry form
  useEffect(() => {
    const trimmed = matchId.trim();
    if (trimmed.length >= 4) {
      const lookup = loadStudentSessionWithStatus(trimmed);
      if (lookup.status === 'valid') {
        setSavedSession(lookup.session);
      } else {
        setSavedSession(null);
        if (lookup.status === 'expired') {
          setError('Your previous session for this match expired. Join again if the waiting room is open.');
        }
      }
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

  const applyReconnectSnapshot = useCallback(
    (snapshot: ServerReconnectSnapshot, resolvedGameType: GameType | null) => {
      serverClock.synchronize(snapshot.serverNowMs);
      setMatchStatus(snapshot.matchStatus);
      setInterruptedReason(snapshot.interruptedReason);
      setResultsPublished(snapshot.resultsPublished);
      setQuestion(snapshot.currentQuestion);
      setLeaderboard(snapshot.leaderboard);
      if (snapshot.tugState) setTugState(snapshot.tugState);
      if (snapshot.myParticipant) {
        setMyParticipant(snapshot.myParticipant);
        if (snapshot.myParticipant.displayName) {
          setDisplayName(snapshot.myParticipant.displayName);
        }
      }
      if (snapshot.currentQuestion) {
        setQuestionIndex(snapshot.currentQuestion.questionIndex);
        setRoundDurationSec(snapshot.currentQuestion.timeLimitSec);
        setParticipantCompleted(false);
      } else if (snapshot.matchStatus === 'IN_PROGRESS' && resolvedGameType === 'TUG_OF_WAR') {
        setParticipantCompleted(true);
      }
      if (snapshot.activeRound && snapshot.activeRound.roundStatus === 'ACTIVE') {
        setDeadlineAtMs(snapshot.activeRound.deadlineAtMs);
        setIsDeadlineExpired(
          snapshot.activeRound.deadlineAtMs !== null && snapshot.activeRound.remainingMs === 0,
        );
      } else {
        setDeadlineAtMs(null);
        setIsDeadlineExpired(false);
      }
      if (snapshot.myAcceptedAnswerForActiveRound) {
        setAccepted({
          questionId: snapshot.myAcceptedAnswerForActiveRound.questionId,
          selectedOptionId: snapshot.myAcceptedAnswerForActiveRound.selectedOptionId,
          isCorrect: snapshot.myAcceptedAnswerForActiveRound.isCorrect,
          scoreDeltaMilli: snapshot.myAcceptedAnswerForActiveRound.scoreDeltaMilli,
          answerDurationMs: snapshot.myAcceptedAnswerForActiveRound.answerDurationMs,
        });
        setSelectedOption(snapshot.myAcceptedAnswerForActiveRound.selectedOptionId);
        setBlankAnswerText(snapshot.myAcceptedAnswerForActiveRound.selectedOptionId);
      } else {
        setAccepted(null);
        setSelectedOption('');
        setBlankAnswerText('');
      }
    },
    [],
  );

  const handleWsMessage = useCallback(
    (msg: ServerWsMessage) => {
      if (msg.type === 'auth.validated' && joined) {
        setFatalSessionBanner(null);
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
        setIsDeadlineExpired(false);
        setSelectedOption('');
        setBlankAnswerText('');
        setSubmittingAnswer(false);
        setAccepted(null);
        setAnswerError('');
        setLastFeedback(null);
        setParticipantCompleted(false);
      }

      if (msg.type === 'timer.sync') {
        if (msg.roundStatus === 'ACTIVE' && msg.deadlineAtMs !== null) {
          setDeadlineAtMs(msg.deadlineAtMs);
          setIsDeadlineExpired(msg.remainingMs === 0);
        } else {
          setDeadlineAtMs(null);
          setIsDeadlineExpired(msg.roundStatus === 'CLOSED');
        }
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
            setIsDeadlineExpired(false);
          }, 650);
        } else if (msg.nextQuestion) {
          const upcoming = msg.nextQuestion;
          tugAdvanceTimerRef.current = window.setTimeout(() => {
            setQuestion(upcoming);
            setQuestionIndex(upcoming.questionIndex);
            setTugStep((s) => s + 1);
            setRoundDurationSec(upcoming.timeLimitSec);
            setDeadlineAtMs(msg.acceptedAtMs + upcoming.timeLimitSec * 1000);
            setIsDeadlineExpired(false);
            setSelectedOption('');
            setBlankAnswerText('');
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
        applyReconnectSnapshot(msg, gameType);
      }
    },
    [applyReconnectSnapshot, displayName, gameType, joined, soundEnabled],
  );

  const handleFatalWsAuth = useCallback(
    (detail: FatalWsAuthError) => {
      if (joined) {
        clearStudentSession(joined.matchId);
      }
      setSavedSession(null);
      setCredential(null);
      setFatalSessionBanner(detail.message);
    },
    [joined],
  );

  const realtime = useRealtimeConnection({
    matchId: joined?.matchId ?? null,
    credential,
    onMessage: handleWsMessage,
    onCredential: setCredential,
    onFatalAuthError: handleFatalWsAuth,
  });

  const handleDeadlineExpired = useCallback(() => {
    setIsDeadlineExpired(true);
  }, []);

  const allowAnswerChangeActive = canStudentChangeAnswer({
    gameType,
    mode: gameMode,
    matchStatus,
    serverAllowAnswerChange,
    isDeadlineExpired,
  });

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
        submittingAnswer ||
        matchStatus !== 'IN_PROGRESS' ||
        realtime.status !== 'connected'
      ) {
        return;
      }
      if (accepted) {
        if (!allowAnswerChangeActive || accepted.selectedOptionId === optionId) {
          return;
        }
      }
      if (isDeadlineExpired || (deadlineAtMs !== null && serverClock.remainingMs(deadlineAtMs) === 0)) {
        setIsDeadlineExpired(true);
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
    [
      accepted,
      allowAnswerChangeActive,
      deadlineAtMs,
      isDeadlineExpired,
      joined,
      matchStatus,
      question,
      realtime,
      soundEnabled,
      submittingAnswer,
    ],
  );

  // Fetch individual score, rank & question-by-question review once match completes or results publish
  const fetchMyDetailedResults = useCallback(async () => {
    if (!joined) return;
    const tokenPayload =
      credential?.type === 'reconnect'
        ? { reconnectToken: credential.token }
        : credential?.type === 'session'
          ? { sessionToken: credential.token }
          : savedSession?.reconnectToken
            ? { reconnectToken: savedSession.reconnectToken }
            : { sessionToken: joined.sessionToken };
    setLoadingMyResults(true);
    try {
      const res = await api.myMatchResults(joined.matchId, tokenPayload);
      setMyDetailedResults(res);
      if (res.tugState) setTugState(res.tugState);
      if (res.myResult) {
        const { rank: _rank, totalParticipants: _total, ...participantView } = res.myResult;
        setMyParticipant(participantView);
      }
    } catch {
      // Ignore transient errors; student can retry via button.
    } finally {
      setLoadingMyResults(false);
    }
  }, [api, credential, joined, savedSession]);

  useEffect(() => {
    if (!joined) return;
    if (matchStatus === 'COMPLETED' || resultsPublished || participantCompleted) {
      void fetchMyDetailedResults();
    }
  }, [fetchMyDetailedResults, joined, matchStatus, participantCompleted, resultsPublished]);

  // Keyboard shortcuts (1–8) for desktop accessibility during live MCQ questions
  useEffect(() => {
    if (
      !question ||
      (question.questionType ?? 'MULTIPLE_CHOICE') !== 'MULTIPLE_CHOICE' ||
      matchStatus !== 'IN_PROGRESS' ||
      submittingAnswer ||
      isDeadlineExpired
    ) {
      return;
    }
    if (accepted && !allowAnswerChangeActive) return;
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
  }, [
    accepted,
    allowAnswerChangeActive,
    isDeadlineExpired,
    matchStatus,
    question,
    submitAnswer,
    submittingAnswer,
  ]);

  async function handleJoin(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    const cleanMatchId = matchId.trim();
    const cleanName = displayName.trim();

    const cleanStudentId = studentId.trim().toUpperCase();
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(cleanMatchId)) {
      setError('Enter a valid match code (4–64 letters, numbers, hyphens, or underscores).');
      return;
    }
    if (!previewMatch?.rosterVerificationRequired && !cleanName) {
      setError('Enter your display name.');
      return;
    }
    if (!/^(?:\d{7}|[ONSR]\d{6})$/.test(cleanStudentId)) {
      setError(
        'Enter your 7-character Student ID (7 digits like 2300101, or O/N/S/R + 6 digits like O210123) — not your class Roll Number.',
      );
      return;
    }

    setBusy(true);
    try {
      const status = await api.publicMatchStatus(cleanMatchId);
      setPreviewMatch(status);
      if (!status.rosterVerificationRequired && !cleanName) {
        throw new Error('Enter your display name to join this match.');
      }
      setMatchTitle(status.title);
      setGameType(status.gameType);
      setGameMode(status.mode);
      setServerAllowAnswerChange(
        status.allowAnswerChange ?? status.customConfig?.allowAnswerChange,
      );
      setRevealPolicy(status.resultRevealPolicy);
      setQuestionCount(status.questionCount);
      setResultsPublished(status.resultsPublished);
      setFatalSessionBanner(null);

      if (shouldPromptForTeamSelectionBeforeJoin(effectiveEntryMode, status.gameType)) {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.set('entry', 'team');
        nextParams.set('matchId', cleanMatchId);
        setSearchParams(nextParams, { replace: true });
        setTeamPromptNotice(
          'This match is Tug of War. Choose Team A or Team B below, then submit to join your squad.',
        );
        return;
      }

      setTeamPromptNotice('');

      if (status.status !== 'LOBBY' && status.status !== 'CREATED') {
        throw new Error(
          `This match is currently ${formatMatchStatus(status.status).toLowerCase()} and is not accepting new registrations.`,
        );
      }

      const response = await api.joinMatch(
        cleanMatchId,
        {
          displayName: cleanName,
          studentId: cleanStudentId,
          ...(status.gameType === 'TUG_OF_WAR' ? { teamId } : {}),
        },
        Boolean(status.rosterVerificationRequired),
      );

      const resolvedDisplayName = response.displayName?.trim() || cleanName || cleanStudentId;
      setDisplayName(resolvedDisplayName);

      saveStudentSession({
        matchId: response.matchId,
        participantId: response.participantId,
        displayName: resolvedDisplayName,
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

  const resumeSession = useCallback(
    async (sessionToResume: StoredStudentSession) => {
      setBusy(true);
      setError('');
      setFatalSessionBanner(null);
      try {
        const status = await api.publicMatchStatus(sessionToResume.matchId);
        const reconnected = await api.reconnectMatch(
          sessionToResume.matchId,
          sessionToResume.reconnectToken,
        );
        const restored = mapReconnectResponseToStudentSession(
          reconnected,
          sessionToResume.displayName,
        );

        setPreviewMatch(status);
        setMatchTitle(status.title);
        setGameType(status.gameType);
        setGameMode(status.mode);
        setServerAllowAnswerChange(
          status.allowAnswerChange ?? status.customConfig?.allowAnswerChange,
        );
        setRevealPolicy(status.resultRevealPolicy);
        setQuestionCount(status.questionCount);
        setDisplayName(restored.displayName);
        setResultsPublished(status.resultsPublished);

        saveStudentSession(restored.stored);
        setSavedSession(restored.stored);
        setSearchParams({ matchId: restored.joined.matchId }, { replace: true });
        setJoined(restored.joined);
        applyReconnectSnapshot(restored.snapshot, status.gameType);
        setCredential({ type: 'session', token: restored.joined.sessionToken });
      } catch (err) {
        clearStudentSession(sessionToResume.matchId);
        setSavedSession(null);
        setError(
          err instanceof ApiClientError
            ? `Session expired or revoked: ${err.message}`
            : err instanceof Error
              ? err.message
              : 'Could not resume your previous session. Please join again if the lobby is open.',
        );
      } finally {
        setBusy(false);
      }
    },
    [api, applyReconnectSnapshot, setSearchParams],
  );

  // Automatically restore an active student session after a page refresh when ?matchId= matches
  useEffect(() => {
    if (autoResumeAttemptedRef.current || joined) return;
    if (initialMatchParam && initialSessionLookup.status === 'valid') {
      autoResumeAttemptedRef.current = true;
      void resumeSession(initialSessionLookup.session);
    }
  }, [initialMatchParam, initialSessionLookup, joined, resumeSession]);

  function handleResumeSavedSession() {
    if (!savedSession) return;
    void resumeSession(savedSession);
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
    setSavedSession(null);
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
    setFatalSessionBanner(null);
    setIsDeadlineExpired(false);
    setServerAllowAnswerChange(undefined);
    setMyDetailedResults(null);
    setBlankAnswerText('');
  }

  const myRank = leaderboard.find((e) => e.participantId === joined?.participantId);
  const resolvedRankNumber = myDetailedResults?.myResult?.rank ?? myRank?.rank ?? null;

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
          <ParticipantEntryView
            effectiveMode={effectiveEntryMode}
            onSelectMode={handleSelectEntryMode}
            matchId={matchId}
            onMatchIdChange={setMatchId}
            displayName={displayName}
            onDisplayNameChange={setDisplayName}
            studentId={studentId}
            onStudentIdChange={(value) => setStudentId(value.toUpperCase())}
            teamId={teamId}
            onTeamIdChange={(nextTeam) => {
              setTeamId(nextTeam);
              setTeamPromptNotice('');
            }}
            previewMatch={previewMatch}
            checkingMatch={checkingMatch}
            onCheckMatch={() => void lookupMatch(matchId)}
            savedSession={savedSession}
            onResumeSavedSession={() => void handleResumeSavedSession()}
            onDismissSavedSession={() => {
              if (!savedSession) return;
              clearStudentSession(savedSession.matchId);
              setSavedSession(null);
            }}
            busy={busy}
            error={error}
            teamPromptNotice={teamPromptNotice}
            onSubmit={handleJoin}
          />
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

            {/* Fatal Session / Reconnection Alert Banner */}
            {fatalSessionBanner ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-400/45 bg-rose-500/12 px-5 py-4 text-sm text-rose-100"
              >
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                  <span>{fatalSessionBanner}</span>
                </div>
                <Button size="sm" variant="secondary" onClick={leaveArena}>
                  Return to Join Screen
                </Button>
              </div>
            ) : realtime.status === 'reconnecting' || realtime.status === 'closed' ? (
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
                    value={resolvedRankNumber ? `#${resolvedRankNumber}` : '—'}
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
                ) : gameType === 'TUG_OF_WAR' && matchStatus === 'IN_PROGRESS' ? (
                  <div
                    role="status"
                    className="surface-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl px-5 py-3.5 text-xs text-slate-300"
                  >
                    <span className="flex items-center gap-2">
                      <Swords className="h-4 w-4 shrink-0 text-cyan-300" />
                      <span>
                        Live Tug of War rope is broadcast on the Host &amp; Projector screen. Student
                        rope and team totals are held under{' '}
                        <strong className="text-white">{formatRevealPolicy(revealPolicy)}</strong>.
                      </span>
                    </span>
                  </div>
                ) : null}

                {/* ACTIVE QUESTION PANEL */}
                {matchStatus === 'IN_PROGRESS' && question && !participantCompleted ? (
                  <section
                    aria-label="Active question"
                    className="surface-panel overflow-hidden rounded-3xl"
                  >
                    {/* Isolated Memoized Countdown Bar & Badge (no full-page 5Hz re-renders) */}
                    <StudentQuestionTimerHeader
                      questionLabel={`Question ${gameType === 'TUG_OF_WAR' ? tugStep : question.questionIndex + 1}`}
                      pointsSummary={
                        previewMatch?.scoringProfile === 'ACCURACY_ONLY'
                          ? `${question.basePoints} pts`
                          : previewMatch?.scoringProfile === 'ACCURACY_NEGATIVE'
                            ? `${question.basePoints} pts · negative marking`
                            : previewMatch?.scoringProfile === 'ACCURACY_PLUS_SPEED' ||
                                previewMatch?.scoringProfile === 'OFFICIAL_PDF' ||
                                (gameType === 'LIVE_QUIZ' && gameMode === 'COMPETITION')
                              ? `${question.basePoints} base pts + speed bonus`
                              : `${question.basePoints} base pts`
                      }
                      deadlineAtMs={deadlineAtMs}
                      roundDurationSec={roundDurationSec}
                      active={matchStatus === 'IN_PROGRESS' && deadlineAtMs !== null}
                      playCountdownTicks={!accepted}
                      soundEnabled={soundEnabled}
                      reducedMotion={reducedMotion}
                      onExpired={handleDeadlineExpired}
                    />

                    <div className="px-5 pb-5 sm:px-8 sm:pb-8">
                      <h2 className="mt-6 font-display text-xl font-bold leading-snug text-white sm:text-2xl lg:text-3xl">
                        {question.prompt}
                      </h2>

                      <div className="mt-7">
                        {(question.questionType ?? 'MULTIPLE_CHOICE') === 'EXACT_MATCH' ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              const trimmed = blankAnswerText.trim();
                              if (trimmed) submitAnswer(trimmed);
                            }}
                            className="space-y-4"
                          >
                            <div>
                              <label
                                htmlFor="exact-match-input"
                                className="mb-2 block text-xs font-semibold text-cyan-200"
                              >
                                Exact-Match Blank Answer
                              </label>
                              <input
                                id="exact-match-input"
                                type="text"
                                value={blankAnswerText}
                                maxLength={256}
                                disabled={
                                  (Boolean(accepted) && !allowAnswerChangeActive) ||
                                  submittingAnswer ||
                                  isDeadlineExpired ||
                                  realtime.status !== 'connected'
                                }
                                onChange={(e) => setBlankAnswerText(e.target.value)}
                                placeholder="Type your answer…"
                                className="w-full rounded-2xl border border-slate-700/80 bg-[#080d1d] px-4 py-3.5 text-base font-medium text-white placeholder:text-slate-500 outline-none focus:border-cyan-400 disabled:opacity-65"
                              />
                            </div>
                            <Button
                              type="submit"
                              size="lg"
                              disabled={
                                !blankAnswerText.trim() ||
                                (Boolean(accepted) && !allowAnswerChangeActive) ||
                                submittingAnswer ||
                                isDeadlineExpired ||
                                realtime.status !== 'connected'
                              }
                              loading={submittingAnswer}
                            >
                              {accepted && allowAnswerChangeActive ? 'Update Answer' : 'Submit Answer'}
                            </Button>
                          </form>
                        ) : (
                          <div className="grid gap-3.5 sm:grid-cols-2">
                            {question.options.map((opt, idx) => {
                              const isSelected = selectedOption === opt.optionId;
                              const isLockedForOption = Boolean(accepted)
                                ? !allowAnswerChangeActive || accepted?.selectedOptionId === opt.optionId
                                : false;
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
                                    isLockedForOption ||
                                    submittingAnswer ||
                                    isDeadlineExpired ||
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
                        )}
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
                              {allowAnswerChangeActive
                                ? ' You may select another option before the timer ends.'
                                : ''}
                            </span>
                            <span className="font-mono text-xs opacity-80 tabular-nums">
                              {formatDurationMs(accepted.answerDurationMs)}
                            </span>
                          </div>
                        ) : (
                          <p className="text-xs text-slate-400">
                            {(question.questionType ?? 'MULTIPLE_CHOICE') === 'EXACT_MATCH'
                              ? 'Type your exact answer above (case & extra spaces are ignored). '
                              : `Select one option (or press keys 1–${question.options.length}). `}
                            {allowAnswerChangeActive
                              ? 'Custom Mode allows changing your selection until the server deadline closes.'
                              : 'Answers lock once acknowledged by the server.'}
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

                {/* Individual Score & Question-by-Question Review */}
                {(matchStatus === 'COMPLETED' || participantCompleted) && (
                  <section className="surface-panel rounded-3xl p-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="font-display text-lg font-bold text-white">
                          Your Individual Performance &amp; Review
                        </h3>
                        <p className="mt-0.5 text-xs text-slate-400">
                          {myDetailedResults?.revealed
                            ? `Policy: ${formatRevealPolicy(revealPolicy)}`
                            : 'Waiting for results to become visible per competition policy.'}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={loadingMyResults}
                        onClick={() => void fetchMyDetailedResults()}
                      >
                        Refresh My Results
                      </Button>
                    </div>

                    {myDetailedResults?.revealed && myDetailedResults.myResult ? (
                      <div className="mt-5 space-y-5">
                        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                          <div className="rounded-2xl border border-slate-800 bg-[#080d1d] p-3.5">
                            <p className="text-[11px] text-slate-400">Final Rank</p>
                            <p className="mt-1 font-mono text-xl font-bold text-amber-200 tabular-nums">
                              #{myDetailedResults.myResult.rank ?? '—'} /{' '}
                              {myDetailedResults.myResult.totalParticipants}
                            </p>
                          </div>
                          <div className="rounded-2xl border border-slate-800 bg-[#080d1d] p-3.5">
                            <p className="text-[11px] text-slate-400">Your Score</p>
                            <p className="mt-1 font-mono text-xl font-bold text-cyan-200 tabular-nums">
                              {formatScoreMilli(myDetailedResults.myResult.scoreMilli)} pts
                            </p>
                          </div>
                          <div className="rounded-2xl border border-slate-800 bg-[#080d1d] p-3.5">
                            <p className="text-[11px] text-slate-400">Accuracy</p>
                            <p className="mt-1 font-mono text-sm font-bold text-emerald-300 tabular-nums">
                              {myDetailedResults.myResult.correctCount ?? 0} correct ·{' '}
                              {myDetailedResults.myResult.wrongCount ?? 0} wrong
                            </p>
                          </div>
                          <div className="rounded-2xl border border-slate-800 bg-[#080d1d] p-3.5">
                            <p className="text-[11px] text-slate-400">Total Answer Time</p>
                            <p className="mt-1 font-mono text-lg font-bold text-white tabular-nums">
                              {formatDurationMs(myDetailedResults.myResult.totalAnswerTimeMs)}
                            </p>
                          </div>
                        </div>

                        {myDetailedResults.review.length > 0 && (
                          <div className="space-y-3">
                            <p className="text-xs font-semibold text-slate-300">
                              Question-by-Question Review
                            </p>
                            {myDetailedResults.review.map((item, idx) => {
                              const submittedDisplay =
                                item.questionType === 'MULTIPLE_CHOICE' && item.selectedOptionId
                                  ? item.options.find((o) => o.optionId === item.selectedOptionId)
                                      ?.label ?? item.selectedOptionId
                                  : item.selectedOptionId;
                              const correctDisplay =
                                item.questionType === 'MULTIPLE_CHOICE' && item.correctOptionId
                                  ? item.options.find((o) => o.optionId === item.correctOptionId)
                                      ?.label ?? item.correctOptionId
                                  : item.acceptedAnswers?.join(' | ') ?? item.correctOptionId;

                              return (
                                <div
                                  key={item.questionId}
                                  className="rounded-2xl border border-slate-800 bg-[#080d1d] p-4 text-xs"
                                >
                                  <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="font-mono font-bold text-cyan-200">
                                      Q#{idx + 1}
                                    </span>
                                    {myDetailedResults.answersRevealed &&
                                      item.isCorrect !== undefined && (
                                        <span
                                          className={
                                            item.isCorrect
                                              ? 'font-semibold text-emerald-300'
                                              : 'font-semibold text-rose-300'
                                          }
                                        >
                                          {item.isCorrect ? 'Correct' : 'Incorrect / Unanswered'}
                                          {item.scoreDeltaMilli !== undefined
                                            ? ` (${item.scoreDeltaMilli >= 0 ? '+' : ''}${formatScoreMilli(item.scoreDeltaMilli)} pts)`
                                            : ''}
                                        </span>
                                      )}
                                  </div>
                                  <p className="mt-1.5 text-sm font-medium text-white">
                                    {item.prompt}
                                  </p>
                                  <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-slate-300">
                                    <span>
                                      Your answer:{' '}
                                      <strong className="text-white">
                                        {submittedDisplay ?? 'Unanswered'}
                                      </strong>
                                    </span>
                                    {myDetailedResults.answersRevealed && correctDisplay && (
                                      <span>
                                        Correct answer:{' '}
                                        <strong className="text-emerald-300">
                                          {correctDisplay}
                                        </strong>
                                      </span>
                                    )}
                                  </div>
                                  {myDetailedResults.answersRevealed && item.explanation && (
                                    <p className="mt-2 rounded-xl border border-slate-800/80 bg-slate-950/60 p-2.5 text-slate-300">
                                      {item.explanation}
                                    </p>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    ) : (
                      <p className="mt-3 text-xs text-slate-400">
                        Detailed personal scores and answer review are held until permitted by{' '}
                        <strong className="text-slate-200">
                          {formatRevealPolicy(revealPolicy)}
                        </strong>
                        .
                      </p>
                    )}
                  </section>
                )}

                {/* Live / Final Leaderboard */}
                {(myDetailedResults?.winners?.length ?? 0) > 0 || leaderboard.length > 0 ? (
                  <LeaderboardTable
                    entries={
                      leaderboard.length > 0
                        ? leaderboard
                        : [...(myDetailedResults?.winners ?? [])]
                    }
                    myParticipantId={joined.participantId}
                    title={
                      revealPolicy === 'WINNERS_ONLY'
                        ? 'Official Winners Podium'
                        : matchStatus === 'COMPLETED'
                          ? 'Final Standings'
                          : 'Live Standings'
                    }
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
