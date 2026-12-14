import {
  Activity,
  AlertTriangle,
  Archive,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Clock3,
  Database,
  Eye,
  EyeOff,
  KeyRound,
  LayoutDashboard,
  Lock,
  LogOut,
  MonitorPlay,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Swords,
  Trash2,
  Trophy,
  Users,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { MatchCreationWizard } from '../components/admin/MatchCreationWizard';
import { ParticipantManagementPanel } from '../components/admin/ParticipantManagementPanel';
import { QuestionBankWorkspace } from '../components/admin/QuestionBankWorkspace';
import { StudentRegistryWorkspace } from '../components/admin/StudentRegistryWorkspace';
import { LeaderboardTable } from '../components/arena/LeaderboardTable';
import { QrCodeCard } from '../components/arena/QrCodeCard';
import { TugOfWarRope3D } from '../components/arena/TugOfWarRope3D';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';
import { ConnectionStatus, type ConnectionHealthState } from '../components/ui/ConnectionStatus';
import { Input } from '../components/ui/Input';
import { StatusBadge } from '../components/ui/StatusBadge';
import type {
  AdminMatchResultsResponse,
  ArchiveOutboxRecord,
  CoordinatorMatchSummary,
  CreateMatchRequest,
  EngineSnapshotView,
  HostCommandName,
  LocalQuestionPack,
  MatchRosterStatusResponse,
} from '../contracts/api';
import type {
  LeaderboardEntry,
  PublicParticipant,
  PublicQuestion,
  ServerWsMessage,
} from '../contracts/ws';
import { useRealtimeConnection } from '../hooks/useRealtimeConnection';
import {
  clearAdminSession,
  getAdminPrincipal,
  saveAdminPrincipal,
  type AdminSessionPrincipal,
} from '../lib/admin-session';
import { ApiClientError, NimbusApiClient } from '../lib/api-client';
import {
  buildJoinLink,
  classifyAdminMatchResultsState,
  formatDurationMs,
  formatMatchStatus,
  formatRevealPolicy,
  getAvailableHostCommands,
  type HostControlDefinition,
} from '../lib/match-rules';
import {
  readStoredQuestionPacks,
  writeStoredQuestionPacks,
} from '../lib/question-packs-store';
import type {
  FatalWsAuthError,
  RealtimeCredential,
  RealtimeStatus,
} from '../lib/realtime-client';

type AdminTab = 'overview' | 'create' | 'live' | 'questions' | 'students' | 'archive' | 'security';

interface MatchDetails {
  readonly registry: CoordinatorMatchSummary;
  readonly engine: EngineSnapshotView;
}

interface CreatedMatchResponse {
  readonly match: { readonly matchId: string };
}

function makeSafeId(): string {
  return crypto.randomUUID().replaceAll('-', '').slice(0, 20);
}

function mapConnectionState(status: RealtimeStatus, hasError: boolean): ConnectionHealthState {
  switch (status) {
    case 'connected':
      return 'CONNECTED';
    case 'connecting':
      return 'CONNECTING';
    case 'reconnecting':
      return 'RECONNECTING';
    case 'closed':
      return hasError ? 'ERROR' : 'OFFLINE';
    default:
      return 'READY';
  }
}

function formatTimestamp(ms: number | null | undefined): string {
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleString();
  } catch {
    return '—';
  }
}

function formatRemainingExpiry(expiresAtMs: number): string {
  const diffMs = Math.max(0, expiresAtMs - Date.now());
  const totalMin = Math.floor(diffMs / 60_000);
  if (totalMin < 60) return `${totalMin}m remaining`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return `${hrs}h ${mins}m remaining`;
}

export function AdminAccessPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const fromLoc = (location.state as { from?: { pathname?: unknown; search?: unknown } } | null)?.from;
  const returnTo =
    typeof fromLoc?.pathname === 'string'
      ? `${fromLoc.pathname}${typeof fromLoc.search === 'string' ? fromLoc.search : ''}`
      : undefined;

  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [adminPrincipal, setAdminPrincipal] = useState<AdminSessionPrincipal | null>(() =>
    getAdminPrincipal(),
  );
  const [api, setApi] = useState<NimbusApiClient | null>(null);
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');

  const [matches, setMatches] = useState<CoordinatorMatchSummary[]>([]);
  const [activeMatchSummary, setActiveMatchSummary] = useState<CoordinatorMatchSummary | null>(
    null,
  );
  const [selectedMatch, setSelectedMatch] = useState<MatchDetails | null>(null);
  const [rosterStatus, setRosterStatus] = useState<MatchRosterStatusResponse | null>(null);
  const [archiveOutbox, setArchiveOutbox] = useState<ArchiveOutboxRecord | null | undefined>(
    undefined,
  );
  const [loadingArchive, setLoadingArchive] = useState(false);

  // Local Question Packs & Wizard initial pack selection
  const [packs, setPacks] = useState<LocalQuestionPack[]>(() => readStoredQuestionPacks());
  const [wizardInitialPackId, setWizardInitialPackId] = useState<string>('');

  // Live Match state
  const [hostCredential, setHostCredential] = useState<RealtimeCredential | null>(null);
  const [participants, setParticipants] = useState<PublicParticipant[]>([]);
  const [participantRefreshTick, setParticipantRefreshTick] = useState<number>(0);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [resultQuestions, setResultQuestions] = useState<AdminMatchResultsResponse['questions']>([]);
  const [liveQuestion, setLiveQuestion] = useState<PublicQuestion | null>(null);
  const [liveDeadlineMs, setLiveDeadlineMs] = useState<number | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<HostControlDefinition | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CoordinatorMatchSummary | null>(null);
  const [jumpQuestionIdx, setJumpQuestionIdx] = useState<number>(0);
  const [interruptReason, setInterruptReason] = useState('Network or stage interruption');
  const [lobbyOpenedAtMs, setLobbyOpenedAtMs] = useState<number | null>(null);
  const [lobbyElapsedSec, setLobbyElapsedSec] = useState<number>(0);

  // Operation state
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Password & Security tab state (strictly React memory; cleared on submit/unmount)
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [changingPassword, setChangingPassword] = useState(false);
  const [passwordChangeError, setPasswordChangeError] = useState('');

  const continueToRequestedPage = useCallback(() => {
    if (typeof returnTo === 'string' && returnTo.startsWith('/') && !returnTo.startsWith('//')) {
      navigate(returnTo, { replace: true });
      return;
    }
    if (location.pathname === '/admin/login') {
      navigate('/admin', { replace: true });
    }
  }, [location.pathname, navigate, returnTo]);

  // Verify active admin session via HttpOnly session cookie across reloads
  useEffect(() => {
    let cancelled = false;
    const candidate = new NimbusApiClient();
    setCheckingSession(true);
    void candidate
      .adminMe()
      .then(async (meRes) => {
        if (cancelled) return;
        saveAdminPrincipal(meRes.admin);
        setAdminPrincipal(meRes.admin);
        const [listRes, activeRes, packsRes] = await Promise.all([
          candidate.listMatches<CoordinatorMatchSummary>(),
          candidate.activeMatch<CoordinatorMatchSummary>().catch(() => ({ activeMatch: null })),
          candidate.listQuestionPacks().catch(() => ({ packs: [] as LocalQuestionPack[] })),
        ]);
        if (cancelled) return;
        setApi(candidate);
        setMatches(listRes.matches);
        setActiveMatchSummary(activeRes.activeMatch);
        if (packsRes.packs.length > 0) {
          const byId = new Map<string, LocalQuestionPack>();
          for (const p of packsRes.packs) byId.set(p.packId, p);
          for (const local of readStoredQuestionPacks()) {
            if (!byId.has(local.packId)) byId.set(local.packId, local);
          }
          const merged = [...byId.values()];
          setPacks(merged);
          writeStoredQuestionPacks(merged);
        }
        if (location.pathname === '/admin/login' || returnTo) {
          continueToRequestedPage();
        }
      })
      .catch(() => {
        clearAdminSession();
        if (!cancelled) {
          setApi(null);
          setAdminPrincipal(null);
        }
      })
      .finally(() => {
        if (!cancelled) setCheckingSession(false);
      });
    return () => {
      cancelled = true;
    };
  }, [continueToRequestedPage, location.pathname, returnTo]);

  // Waiting-room elapsed reminder (never auto-starts per AGENTS.md)
  useEffect(() => {
    if (selectedMatch?.engine.status !== 'LOBBY') {
      setLobbyOpenedAtMs(null);
      setLobbyElapsedSec(0);
      return;
    }
    const base = lobbyOpenedAtMs ?? Date.now();
    if (lobbyOpenedAtMs === null) setLobbyOpenedAtMs(base);
    const id = window.setInterval(() => {
      setLobbyElapsedSec(Math.floor((Date.now() - base) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [selectedMatch?.engine.status, lobbyOpenedAtMs]);

  // Ensure any typed password inputs are cleared from component memory on unmount
  useEffect(() => {
    return () => {
      setPasswordInput('');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    };
  }, []);

  const handleHostMessage = useCallback((message: ServerWsMessage) => {
    switch (message.type) {
      case 'lobby.snapshot':
        setParticipants(message.participants);
        setParticipantRefreshTick((n) => n + 1);
        break;
      case 'player.joined':
        setParticipants((current) => [
          ...current.filter((p) => p.participantId !== message.participant.participantId),
          message.participant,
        ]);
        setParticipantRefreshTick((n) => n + 1);
        break;
      case 'player.disconnected':
        setParticipants((current) =>
          current.map((p) =>
            p.participantId === message.participantId ? { ...p, connected: false } : p,
          ),
        );
        setParticipantRefreshTick((n) => n + 1);
        break;
      case 'leaderboard.updated':
        setLeaderboard(message.entries);
        setParticipantRefreshTick((n) => n + 1);
        if (message.tugState) {
          setSelectedMatch((current) =>
            current ? { ...current, engine: { ...current.engine, tugState: message.tugState } } : current,
          );
        }
        break;
      case 'question.delivered':
        setLiveQuestion(message.question);
        setLiveDeadlineMs(message.deadlineAtMs);
        break;
      case 'timer.sync':
        setLiveDeadlineMs(message.roundStatus === 'ACTIVE' ? message.deadlineAtMs : null);
        break;
      case 'reconnect.snapshot':
        setParticipants(message.leaderboard.map(({ rank: _rank, ...participant }) => participant));
        setLeaderboard(message.leaderboard);
        setLiveQuestion(message.currentQuestion);
        setLiveDeadlineMs(
          message.activeRound?.roundStatus === 'ACTIVE' ? message.activeRound.deadlineAtMs : null,
        );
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
  }, []);

  const handleHostFatalAuth = useCallback((detail: FatalWsAuthError) => {
    setHostCredential(null);
    setError(`Host realtime session ended: ${detail.message}`);
  }, []);

  const hostRealtime = useRealtimeConnection({
    matchId: selectedMatch?.engine.matchId ?? null,
    credential: hostCredential,
    onMessage: handleHostMessage,
    onCredential: setHostCredential,
    onFatalAuthError: handleHostFatalAuth,
  });

  const refreshMatches = useCallback(
    async (client: NimbusApiClient | null = api) => {
      if (!client) return;
      const [listRes, activeRes] = await Promise.all([
        client.listMatches<CoordinatorMatchSummary>(),
        client.activeMatch<CoordinatorMatchSummary>().catch(() => ({ activeMatch: null })),
      ]);
      setMatches(listRes.matches);
      setActiveMatchSummary(activeRes.activeMatch);
    },
    [api],
  );

  const loadArchiveStatus = useCallback(
    async (matchId: string, client: NimbusApiClient | null = api) => {
      if (!client) return;
      setLoadingArchive(true);
      try {
        const res = await client.archiveStatus(matchId);
        setArchiveOutbox(res.outbox ?? null);
      } catch {
        setArchiveOutbox(null);
      } finally {
        setLoadingArchive(false);
      }
    },
    [api],
  );

  const openMatch = useCallback(
    async (matchId: string, targetTab: AdminTab = 'live', client: NimbusApiClient | null = api) => {
      if (!client) return;
      setBusy(true);
      setError('');
      setPendingConfirm(null);
      setHostCredential(null);
      try {
        const details = await client.matchDetails<MatchDetails>(matchId);
        setSelectedMatch(details);
        setParticipants([]);
        setLeaderboard([]);
        setResultQuestions([]);
        setLiveQuestion(null);
        setLiveDeadlineMs(details.engine.activeRound?.deadlineAtMs ?? null);
        setActiveTab(targetTab);
        void client.rosterStatus(matchId).then(setRosterStatus).catch(() => setRosterStatus(null));

        if (['COMPLETED', 'CANCELLED'].includes(details.engine.status)) {
          setHostCredential(null);
          try {
            const results = await client.matchResults(matchId);
            setLeaderboard([...results.leaderboard]);
            setResultQuestions(results.questions ?? []);
            setArchiveOutbox(results.outbox ?? null);
            setSelectedMatch((cur) => (cur ? { ...cur, engine: results.engine } : cur));
          } catch {
            void loadArchiveStatus(matchId, client);
          }
        } else {
          try {
            const host = await client.createHostSession<{ sessionToken: string }>(matchId);
            setHostCredential({ type: 'session', token: host.sessionToken });
          } catch {
            setHostCredential(null);
          }
          void loadArchiveStatus(matchId, client);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load match details.');
      } finally {
        setBusy(false);
      }
    },
    [api, loadArchiveStatus],
  );

  async function handleRetryArchive(): Promise<void> {
    if (!api || !selectedMatch) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api.retryArchive(selectedMatch.engine.matchId);
      setArchiveOutbox(res.outbox ?? null);
      setNotice(
        `Archive retry executed (status: ${String(res.flushResult?.status ?? res.outbox?.status ?? 'checked')}).`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Archive retry failed.');
    } finally {
      setBusy(false);
    }
  }

  function exportResults(format: 'json' | 'csv'): void {
    if (!selectedMatch) return;
    const matchId = selectedMatch.engine.matchId;
    let blob: Blob;
    let ext: string;
    if (format === 'json') {
      blob = new Blob(
        [
          JSON.stringify(
            {
              match: selectedMatch.engine,
              leaderboard,
              exportedAt: new Date().toISOString(),
            },
            null,
            2,
          ),
        ],
        { type: 'application/json' },
      );
      ext = 'json';
    } else {
      const header = 'rank,displayName,teamId,scorePoints,totalAnswerTimeMs,correct,wrong,unanswered';
      const rows = leaderboard.map((e) =>
        [
          e.rank,
          `"${e.displayName.replace(/"/g, '""')}"`,
          e.teamId ?? '',
          e.scoreMilli !== null ? e.scoreMilli / 1000 : '',
          e.totalAnswerTimeMs ?? '',
          e.correctCount ?? '',
          e.wrongCount ?? '',
          e.unansweredCount ?? '',
        ].join(','),
      );
      blob = new Blob([[header, ...rows].join('\r\n')], { type: 'text/csv;charset=utf-8' });
      ext = 'csv';
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${matchId}-results.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function resetLocalAdminState(nextNotice: string): void {
    clearAdminSession();
    setApi(null);
    setAdminPrincipal(null);
    setPasswordInput('');
    setShowPassword(false);
    setCurrentPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setShowCurrentPassword(false);
    setShowNewPassword(false);
    setShowConfirmPassword(false);
    setPasswordChangeError('');
    setActiveTab('overview');
    setMatches([]);
    setActiveMatchSummary(null);
    setSelectedMatch(null);
    setRosterStatus(null);
    setHostCredential(null);
    setParticipants([]);
    setLeaderboard([]);
    setError('');
    setNotice(nextNotice);
  }

  async function handleSignIn(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (!passwordInput) {
      setError('Enter the administrator password.');
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    const submittedPassword = passwordInput;
    const candidate = new NimbusApiClient();
    try {
      const loginRes = await candidate.adminLogin(submittedPassword);
      setPasswordInput('');
      setShowPassword(false);
      saveAdminPrincipal(loginRes.admin);
      setAdminPrincipal(loginRes.admin);
      setApi(candidate);
      if (returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//')) {
        navigate(returnTo, { replace: true });
        return;
      }
      if (location.pathname === '/admin/login') {
        navigate('/admin', { replace: true });
        return;
      }
      const [listRes, activeRes, packsRes] = await Promise.all([
        candidate.listMatches<CoordinatorMatchSummary>(),
        candidate.activeMatch<CoordinatorMatchSummary>().catch(() => ({ activeMatch: null })),
        candidate.listQuestionPacks().catch(() => ({ packs: [] as LocalQuestionPack[] })),
      ]);
      setMatches(listRes.matches);
      setActiveMatchSummary(activeRes.activeMatch);
      if (packsRes.packs.length > 0) {
        const byId = new Map<string, LocalQuestionPack>();
        for (const p of packsRes.packs) byId.set(p.packId, p);
        for (const local of readStoredQuestionPacks()) {
          if (!byId.has(local.packId)) byId.set(local.packId, local);
        }
        const merged = [...byId.values()];
        setPacks(merged);
        writeStoredQuestionPacks(merged);
      }
      continueToRequestedPage();
    } catch (err) {
      setPasswordInput('');
      setShowPassword(false);
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Invalid administrator credentials. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut(): Promise<void> {
    const activeClient = api ?? new NimbusApiClient();
    await activeClient.adminLogout().catch(() => {});
    resetLocalAdminState('Signed out cleanly and revoked active administrator session.');
    navigate('/admin/login', { replace: true });
  }

  async function handleChangePassword(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    if (!api) return;
    setPasswordChangeError('');

    if (!currentPassword) {
      setPasswordChangeError('Enter your current administrator password.');
      return;
    }
    if (newPassword.length < 12) {
      setPasswordChangeError('New password must be at least 12 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordChangeError('New password and confirmation do not match.');
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordChangeError('New password must be different from your current password.');
      return;
    }

    setChangingPassword(true);
    try {
      await api.changeAdminPassword({
        currentPassword,
        newPassword,
        confirmPassword,
      });
      resetLocalAdminState(
        'Password changed successfully. All previous sessions have been signed out—please sign in with your new password.',
      );
      navigate('/admin/login', { replace: true });
    } catch (err) {
      setPasswordChangeError(
        err instanceof ApiClientError
          ? err.message
          : 'Could not update administrator password. Please check your entries and try again.',
      );
    } finally {
      setChangingPassword(false);
    }
  }

  async function handleWizardCreateMatch(payload: CreateMatchRequest): Promise<void> {
    if (!api) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const created = (await api.createMatch(payload)) as CreatedMatchResponse;
      await refreshMatches(api);
      await openMatch(created.match.matchId, 'live', api);
      setNotice('Competition created. Open the waiting room when ready for students to join.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create competition.');
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmDeleteMatch(): Promise<void> {
    if (!api || !deleteTarget) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api.deleteMatch(deleteTarget.matchId);
      if (selectedMatch?.engine.matchId === deleteTarget.matchId) {
        setSelectedMatch(null);
        setLeaderboard([]);
        setResultQuestions([]);
        setArchiveOutbox(null);
        setHostCredential(null);
      }
      setNotice(`Deleted competition "${deleteTarget.title}" (${deleteTarget.matchId}).`);
      setDeleteTarget(null);
      await refreshMatches(api);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete competition.');
    } finally {
      setBusy(false);
    }
  }

  async function sendHostCommand(
    command: HostCommandName,
    extra: {
      readonly recoveryAction?: 'RESUME_ROUND' | 'CLOSE_ROUND_AND_CONTINUE' | 'END_MATCH';
      readonly questionIndex?: number;
      readonly reason?: string;
    } = {},
  ): Promise<void> {
    if (!api || !selectedMatch) return;
    setBusy(true);
    setError('');
    setNotice('');
    setPendingConfirm(null);
    try {
      const targetMatchId = selectedMatch.engine.matchId;
      const submitWithFreshSeq = async () => {
        const latest = await api.matchDetails<MatchDetails>(targetMatchId);
        return api.sendHostCommand(targetMatchId, {
          commandId: makeSafeId(),
          command,
          expectedEventSeq: latest.engine.eventSeq,
          ...extra,
        });
      };

      try {
        await submitWithFreshSeq();
      } catch (err) {
        if (err instanceof ApiClientError && err.code === 'INVALID_COMMAND_VERSION') {
          await submitWithFreshSeq();
        } else {
          throw err;
        }
      }

      const updated = await api.matchDetails<MatchDetails>(targetMatchId);
      setSelectedMatch(updated);
      await refreshMatches(api);
      if (
        ['END_MATCH', 'PUBLISH_RESULTS', 'RECOVER_MATCH'].includes(command) ||
        updated.engine.status === 'COMPLETED'
      ) {
        if (['COMPLETED', 'CANCELLED'].includes(updated.engine.status)) {
          try {
            const results = await api.matchResults(targetMatchId);
            setLeaderboard([...results.leaderboard]);
            setResultQuestions(results.questions ?? []);
            setArchiveOutbox(results.outbox ?? null);
            setSelectedMatch((cur) => (cur ? { ...cur, engine: results.engine } : cur));
          } catch {
            void loadArchiveStatus(targetMatchId, api);
          }
        } else {
          void loadArchiveStatus(targetMatchId, api);
        }
      }
      setNotice(`${command.replaceAll('_', ' ')} executed successfully.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Command failed. Refresh match status and retry.');
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeParticipantById(
    participantId: string,
    displayName: string,
  ): Promise<void> {
    if (!api || !selectedMatch) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.revokeSession(selectedMatch.engine.matchId, {
        participantId,
      });
      setParticipants((current) =>
        current.map((p) =>
          p.participantId === participantId ? { ...p, connected: false } : p,
        ),
      );
      setParticipantRefreshTick((n) => n + 1);
      setNotice(
        `Revoked ${res.revokedCount} active session${res.revokedCount === 1 ? '' : 's'} for ${displayName}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to revoke session.');
    } finally {
      setBusy(false);
    }
  }

  const totalLocalQuestions = useMemo(
    () => packs.reduce((sum, p) => sum + p.questions.length, 0),
    [packs],
  );

  const availableCommands = useMemo(() => {
    if (!selectedMatch) return [];
    return getAvailableHostCommands(
      selectedMatch.engine.gameType,
      selectedMatch.engine.status,
      selectedMatch.engine.resultsPublished,
    );
  }, [selectedMatch]);

  const joinUrl = useMemo(() => {
    if (!selectedMatch) return '';
    return buildJoinLink(
      window.location.origin,
      selectedMatch.engine.matchId,
      selectedMatch.engine.gameType,
    );
  }, [selectedMatch]);

  if (checkingSession && !api) {
    return (
      <AppShell>
        <div className="mx-auto max-w-md py-16 text-center text-sm text-slate-400">
          Verifying administrator session…
        </div>
      </AppShell>
    );
  }

  // UNAUTHENTICATED SIGN-IN VIEW
  if (!api) {
    return (
      <AppShell>
        <div className="mx-auto max-w-5xl">
          <Link
            to="/"
            className="mb-6 inline-flex items-center gap-2 text-xs font-medium text-slate-400 transition-colors hover:text-cyan-200"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to overview
          </Link>

          <div className="surface-panel grid overflow-hidden rounded-[2rem] lg:grid-cols-2">
            {/* Left Command Brand Panel */}
            <div className="relative flex min-h-[420px] flex-col justify-between bg-gradient-to-br from-[#0e1938] via-[#090f24] to-[#081b2a] p-8 sm:p-10">
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -top-24 -right-24 h-64 w-64 rounded-full bg-cyan-500/12 blur-3xl"
              />
              <div className="relative">
                <div className="mb-6 grid h-12 w-12 place-items-center rounded-2xl border border-cyan-400/35 bg-cyan-500/15 text-cyan-200">
                  <ShieldCheck className="h-6 w-6" />
                </div>
                <p className="text-xs font-semibold text-cyan-300">Operator Console</p>
                <h1 className="mt-2 font-display text-4xl font-black tracking-tight text-white">
                  Command the Arena.
                </h1>
                <p className="mt-4 max-w-sm text-sm leading-relaxed text-slate-300">
                  Launch official Live Quiz or Tug of War matches, manage waiting rooms with QR
                  check-in, broadcast to projectors, and inspect permanent DynamoDB archives.
                </p>

                <ul className="mt-6 space-y-2.5 text-xs text-slate-300">
                  <li className="flex items-center gap-2.5">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-cyan-300" />
                    Single-active-match concurrency enforced by Cloudflare Coordinator
                  </li>
                  <li className="flex items-center gap-2.5">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-cyan-300" />
                    Server-authoritative Live Quiz &amp; Tug of War scoring across 4 profiles
                  </li>
                  <li className="flex items-center gap-2.5">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-cyan-300" />
                    Permanent D1 student registry, session revocation, and DynamoDB archival
                  </li>
                </ul>
              </div>

              <p className="relative mt-8 text-xs text-slate-400">
                Single-administrator password authentication · NIMBUS Arena Console
              </p>
            </div>

            {/* Right Sign-In Form */}
            <div className="flex flex-col justify-center p-7 sm:p-10">
              <p className="text-xs font-semibold text-cyan-300">Administrator Access</p>
              <h2 className="mt-1.5 font-display text-2xl font-bold text-white">
                Admin Login
              </h2>
              <p className="mt-2 text-sm text-slate-400">
                Enter the NIMBUS administrator password to open the Command Center.
              </p>

              {returnTo && (
                <div className="mt-4 rounded-xl border border-cyan-400/30 bg-cyan-500/8 px-3.5 py-2.5 text-xs text-cyan-100">
                  Sign in required to open <code className="font-mono">{returnTo}</code>.
                  You will be redirected automatically after verification.
                </div>
              )}

              <form onSubmit={(e) => void handleSignIn(e)} className="mt-6 space-y-4">
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="admin-password-input"
                      className="text-xs font-medium text-slate-300"
                    >
                      Admin Password
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-200"
                    >
                      {showPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                      {showPassword ? 'Hide' : 'Show'}
                    </button>
                  </div>
                  <input
                    id="admin-password-input"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    placeholder="Enter administrator password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    required
                    maxLength={128}
                    className="w-full rounded-xl border border-slate-700/80 bg-[#080d1d] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
                  />
                </div>

                {notice && (
                  <div
                    role="status"
                    className="rounded-2xl border border-emerald-400/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-100"
                  >
                    {notice}
                  </div>
                )}

                {error && (
                  <div
                    role="alert"
                    className="rounded-2xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-100"
                  >
                    {error}
                  </div>
                )}

                <Button type="submit" size="lg" fullWidth loading={busy}>
                  Sign In
                </Button>
              </form>

              <p className="mt-5 text-xs leading-relaxed text-slate-400">
                Sessions are verified server-side and protected with a secure 8-hour HttpOnly cookie.
                Students do not need an administrator password to join public competitions.
              </p>
            </div>
          </div>
        </div>
      </AppShell>
    );
  }

  // AUTHENTICATED ADMIN COMMAND CENTER
  return (
    <AppShell>
      <div className="mx-auto max-w-7xl space-y-6">
        {/* Top Command Header */}
        <section className="surface-panel flex flex-wrap items-center justify-between gap-4 rounded-3xl p-5 sm:p-6">
          <div>
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="font-display text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
                Admin Command Center
              </h1>
              <StatusBadge
                label={
                  adminPrincipal
                    ? `${adminPrincipal.adminId} · ${adminPrincipal.role}`
                    : 'Operator Verified'
                }
                tone="emerald"
              />
              {adminPrincipal && (
                <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                  {formatRemainingExpiry(adminPrincipal.expiresAtMs)}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Manage Live Quiz & Tug of War matches, question sets, projector display, and archive
              status.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              to={
                selectedMatch
                  ? `/projector?matchId=${encodeURIComponent(selectedMatch.engine.matchId)}`
                  : '/projector'
              }
            >
              <Button variant="secondary" size="sm" leftIcon={<MonitorPlay className="h-4 w-4" />}>
                Projector
              </Button>
            </Link>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void refreshMatches()}
              leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
            >
              Refresh
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void handleSignOut()}
              leftIcon={<LogOut className="h-3.5 w-3.5" />}
            >
              Sign Out
            </Button>
          </div>
        </section>

        {/* Primary Workspace Tabs */}
        <nav
          aria-label="Admin sections"
          className="flex items-center gap-1.5 overflow-x-auto rounded-2xl border border-slate-800/90 bg-[#080d1d] p-1.5"
        >
          {(
            [
              { id: 'overview', label: 'Overview', icon: LayoutDashboard },
              { id: 'create', label: 'Create Match', icon: Plus },
              { id: 'live', label: 'Live Control', icon: PlayCircle },
              { id: 'questions', label: 'Question Bank', icon: BookOpen },
              { id: 'students', label: 'Students', icon: Users },
              { id: 'archive', label: 'Results & Archive', icon: Archive },
              { id: 'security', label: 'Password & Security', icon: Lock },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveTab(id)}
              className={[
                'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors',
                activeTab === id
                  ? 'bg-cyan-500/18 text-cyan-100'
                  : 'text-slate-400 hover:bg-white/[0.04] hover:text-slate-200',
              ].join(' ')}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </nav>

        {/* Feedback Banners */}
        {error && (
          <div
            role="alert"
            className="flex items-start gap-2.5 rounded-2xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-100"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
            <span>{error}</span>
          </div>
        )}
        {notice && (
          <div
            role="status"
            className="flex items-start gap-2.5 rounded-2xl border border-emerald-400/30 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-100"
          >
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
            <span>{notice}</span>
          </div>
        )}

        {/* TAB 1: OVERVIEW */}
        {activeTab === 'overview' && (
          <div className="space-y-6">
            {/* Compact KPI Row */}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="surface-panel rounded-2xl p-5">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="text-xs font-medium">Server Matches</span>
                  <Activity className="h-4 w-4 text-cyan-300" />
                </div>
                <p className="mt-3 font-mono text-3xl font-bold text-white tabular-nums">
                  {matches.length}
                </p>
                <p className="mt-1 text-xs text-slate-400">Recent coordinator history</p>
              </div>

              <div className="surface-panel rounded-2xl p-5">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="text-xs font-medium">Completed</span>
                  <Trophy className="h-4 w-4 text-amber-300" />
                </div>
                <p className="mt-3 font-mono text-3xl font-bold text-white tabular-nums">
                  {matches.filter((m) => m.status === 'COMPLETED').length}
                </p>
                <p className="mt-1 text-xs text-slate-400">Ready for archive review</p>
              </div>

              <div className="surface-panel rounded-2xl p-5">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="text-xs font-medium">Saved Packs</span>
                  <BookOpen className="h-4 w-4 text-violet-300" />
                </div>
                <p className="mt-3 font-mono text-3xl font-bold text-white tabular-nums">
                  {packs.length}
                </p>
                <p className="mt-1 text-xs text-slate-400 tabular-nums">
                  {totalLocalQuestions} local questions
                </p>
              </div>

              <div className="surface-panel rounded-2xl p-5">
                <div className="flex items-center justify-between text-slate-400">
                  <span className="text-xs font-medium">Active Arena</span>
                  <Clock3 className="h-4 w-4 text-emerald-300" />
                </div>
                <p className="mt-3 font-display text-lg font-bold text-white truncate">
                  {activeMatchSummary ? formatMatchStatus(activeMatchSummary.status) : 'Idle'}
                </p>
                <p className="mt-1 truncate text-xs text-slate-400">
                  {activeMatchSummary ? activeMatchSummary.title : 'Ready to launch a match'}
                </p>
              </div>
            </div>

            {/* Active Match Spotlight */}
            {activeMatchSummary && (
              <section className="surface-panel flex flex-wrap items-center justify-between gap-4 rounded-3xl border-cyan-400/35 p-6">
                <div>
                  <StatusBadge label="Active Match Running" tone="cyan" liveDot />
                  <h2 className="mt-2 font-display text-xl font-bold text-white">
                    {activeMatchSummary.title}
                  </h2>
                  <p className="mt-1 font-mono text-xs text-slate-400">
                    {activeMatchSummary.matchId} · {formatMatchStatus(activeMatchSummary.status)}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    onClick={() => void openMatch(activeMatchSummary.matchId, 'live')}
                  >
                    Open Live Control
                  </Button>
                  <Link
                    to={`/projector?matchId=${encodeURIComponent(activeMatchSummary.matchId)}`}
                  >
                    <Button variant="secondary" leftIcon={<MonitorPlay className="h-4 w-4" />}>
                      Launch Projector
                    </Button>
                  </Link>
                </div>
              </section>
            )}

            {/* Recent Matches Table */}
            <section className="surface-panel overflow-hidden rounded-3xl">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 px-6 py-4">
                <div>
                  <h2 className="font-display text-lg font-bold text-white">Recent Competitions</h2>
                  <p className="text-xs text-slate-400">
                    Up to 25 recent matches tracked by the Cloudflare GameCoordinator
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setActiveTab('create')}
                  leftIcon={<Plus className="h-4 w-4" />}
                >
                  New Competition
                </Button>
              </div>

              {matches.length === 0 ? (
                <div className="p-10 text-center">
                  <Swords className="mx-auto h-9 w-9 text-cyan-300" />
                  <p className="mt-3 font-display text-base font-bold text-white">
                    No competitions created yet
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Create your first Live Quiz or Tug of War match from your Question Bank.
                  </p>
                  <Button
                    size="sm"
                    variant="primary"
                    className="mt-4"
                    onClick={() => setActiveTab('create')}
                  >
                    Create First Match
                  </Button>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-slate-800/80 text-xs text-slate-400">
                        <th className="px-6 py-3 font-medium">Competition</th>
                        <th className="px-3 py-3 font-medium">Status</th>
                        <th className="hidden px-3 py-3 font-medium sm:table-cell">Match ID</th>
                        <th className="hidden px-3 py-3 font-medium md:table-cell">Created</th>
                        <th className="px-6 py-3 text-right font-medium">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {matches.map((m) => (
                        <tr key={m.matchId} className="hover:bg-white/[0.02]">
                          <td className="px-6 py-3.5 font-semibold text-white">{m.title}</td>
                          <td className="px-3 py-3.5">
                            <StatusBadge
                              label={formatMatchStatus(m.status)}
                              status={m.status}
                              liveDot={m.status === 'IN_PROGRESS'}
                            />
                          </td>
                          <td className="hidden px-3 py-3.5 font-mono text-xs text-slate-400 sm:table-cell">
                            {m.matchId}
                          </td>
                          <td className="hidden px-3 py-3.5 text-xs text-slate-400 tabular-nums md:table-cell">
                            {formatTimestamp(m.createdAtMs)}
                          </td>
                          <td className="px-6 py-3.5 text-right">
                            <div className="inline-flex items-center gap-2">
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                  void openMatch(
                                    m.matchId,
                                    m.status === 'COMPLETED' ? 'archive' : 'live',
                                  )
                                }
                              >
                                {m.status === 'COMPLETED' ? 'Results' : 'Manage'}
                              </Button>
                              {['COMPLETED', 'CANCELLED'].includes(m.status) ? (
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  title="Delete completed or cancelled competition"
                                  onClick={() => setDeleteTarget(m)}
                                  leftIcon={<Trash2 className="h-3.5 w-3.5 text-rose-300" />}
                                >
                                  Delete
                                </Button>
                              ) : (
                                <span
                                  title="End or cancel this active match before deleting"
                                  className="inline-flex cursor-not-allowed items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-slate-500"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  Active
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}

        {/* SAFE MATCH DELETION CONFIRMATION MODAL */}
        {deleteTarget && (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-match-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
          >
            <div className="w-full max-w-md rounded-3xl border border-rose-500/40 bg-[#0b1224] p-6 shadow-2xl">
              <div className="flex items-start gap-3">
                <div className="grid h-10 w-10 shrink-0 place-items-center rounded-2xl border border-rose-500/35 bg-rose-500/15 text-rose-300">
                  <Trash2 className="h-5 w-5" />
                </div>
                <div>
                  <h3 id="delete-match-title" className="font-display text-lg font-bold text-white">
                    Delete Competition?
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-slate-300">
                    This permanently deletes live room data and removes{' '}
                    <strong className="text-white">{deleteTarget.title}</strong> (
                    <code className="font-mono text-cyan-200">{deleteTarget.matchId}</code>) from
                    the competition list. Completed DynamoDB archives remain untouched.
                  </p>
                </div>
              </div>
              <div className="mt-5 flex items-center justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => setDeleteTarget(null)}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="danger"
                  loading={busy}
                  onClick={() => void handleConfirmDeleteMatch()}
                  leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                >
                  Delete Permanently
                </Button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: CREATE MATCH (3-STEP WIZARD) */}
        {activeTab === 'create' && (
          <MatchCreationWizard
            questionPacks={packs}
            initialPackId={wizardInitialPackId}
            activeMatchBlocked={Boolean(activeMatchSummary)}
            activeMatchTitle={activeMatchSummary?.title ?? null}
            busy={busy}
            onOpenQuestionBank={() => setActiveTab('questions')}
            onCreateMatch={handleWizardCreateMatch}
          />
        )}

        {/* TAB 3: LIVE CONTROL */}
        {activeTab === 'live' && (
          <div className="space-y-6">
            {!selectedMatch ? (
              <section className="surface-panel rounded-3xl p-10 text-center">
                <Swords className="mx-auto h-10 w-10 text-cyan-300" />
                <h2 className="mt-4 font-display text-xl font-bold text-white">
                  No competition selected
                </h2>
                <p className="mx-auto mt-1.5 max-w-md text-sm text-slate-400">
                  Pick an existing match from Overview or create a new Live Quiz / Tug of War
                  competition to control it here.
                </p>
                <div className="mt-5 flex justify-center gap-2.5">
                  <Button variant="primary" onClick={() => setActiveTab('create')}>
                    Create Match
                  </Button>
                  <Button variant="secondary" onClick={() => setActiveTab('overview')}>
                    View Matches
                  </Button>
                </div>
              </section>
            ) : (
              <>
                {/* Match Header & Host Lifecycle Controls */}
                <section className="surface-panel rounded-3xl p-6">
                  <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-800/80 pb-5">
                    <div>
                      <div className="flex flex-wrap items-center gap-3">
                        <StatusBadge
                          label={
                            selectedMatch.engine.gameType === 'LIVE_QUIZ'
                              ? 'Live Quiz'
                              : 'Tug of War'
                          }
                          tone="cyan"
                        />
                        <StatusBadge
                          label={
                            selectedMatch.engine.mode === 'COMPETITION'
                              ? 'Official Rules'
                              : 'Custom Mode'
                          }
                          tone={selectedMatch.engine.mode === 'COMPETITION' ? 'emerald' : 'amber'}
                        />
                        <StatusBadge
                          label={formatMatchStatus(selectedMatch.engine.status)}
                          status={selectedMatch.engine.status}
                          liveDot={selectedMatch.engine.status === 'IN_PROGRESS'}
                        />
                      </div>
                      <h2 className="mt-2 font-display text-2xl font-extrabold text-white">
                        {selectedMatch.engine.title}
                      </h2>
                      <p className="mt-1 font-mono text-xs text-slate-400">
                        Match ID: {selectedMatch.engine.matchId} · Event Seq #
                        {selectedMatch.engine.eventSeq}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <ConnectionStatus
                        state={mapConnectionState(hostRealtime.status, Boolean(hostRealtime.error))}
                        detail={
                          hostRealtime.status === 'connected'
                            ? 'Host WS Live'
                            : `Host WS ${hostRealtime.status}`
                        }
                      />
                      <Link
                        to={`/projector?matchId=${encodeURIComponent(selectedMatch.engine.matchId)}`}
                      >
                        <Button
                          size="sm"
                          variant="secondary"
                          leftIcon={<MonitorPlay className="h-4 w-4" />}
                        >
                          Projector View
                        </Button>
                      </Link>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void openMatch(selectedMatch.engine.matchId, 'live')}
                        leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                      >
                        Sync
                      </Button>
                    </div>
                  </div>

                  {/* Quick Telemetry Strip */}
                  <div className="mt-5 grid gap-3 sm:grid-cols-4">
                    <div className="rounded-2xl border border-slate-800 bg-[#080d1d] p-4">
                      <p className="text-xs text-slate-400">Question Progress</p>
                      <p className="mt-1 font-mono text-xl font-bold text-white tabular-nums">
                        {Math.max(0, selectedMatch.engine.currentQuestionIndex + 1)} /{' '}
                        {selectedMatch.engine.questionCount}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-slate-800 bg-[#080d1d] p-4">
                      <p className="text-xs text-slate-400">Participants Joined</p>
                      <p className="mt-1 font-mono text-xl font-bold text-cyan-200 tabular-nums">
                        {participants.length}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-slate-800 bg-[#080d1d] p-4">
                      <p className="text-xs text-slate-400">Online Right Now</p>
                      <p className="mt-1 font-mono text-xl font-bold text-emerald-300 tabular-nums">
                        {participants.filter((p) => p.connected).length}
                      </p>
                    </div>
                    <div className="rounded-2xl border border-slate-800 bg-[#080d1d] p-4">
                      <p className="text-xs text-slate-400">Results Reveal</p>
                      <p className="mt-1 text-sm font-semibold text-white">
                        {selectedMatch.engine.resultsPublished ? 'Published' : 'Unpublished'}
                      </p>
                    </div>
                  </div>

                  {/* Tug of War Question Distribution & Roster Divisibility Status */}
                  {selectedMatch.engine.gameType === 'TUG_OF_WAR' && (() => {
                    const teamACount = participants.filter((p) => p.teamId === 'A').length;
                    const teamBCount = participants.filter((p) => p.teamId === 'B').length;
                    const maxTeamSize = Math.max(teamACount, teamBCount);
                    const qCount = selectedMatch.engine.questionCount;
                    const summary = selectedMatch.engine.uniqueAllocationSummary;
                    return (
                      <div className="mt-4 rounded-2xl border border-slate-800 bg-[#080d1d] p-4 text-xs">
                        <p className="font-semibold text-slate-200">
                          Question distribution:{' '}
                          {selectedMatch.engine.questionDistributionMode === 'UNIQUE_PER_PLAYER'
                            ? 'Mirrored Unique Allocation · Custom'
                            : 'Shared set · Official PDF'}
                        </p>
                        {selectedMatch.engine.questionDistributionMode === 'UNIQUE_PER_PLAYER' && (
                          <p className="mt-1 leading-relaxed text-slate-400 tabular-nums">
                            Team A: {teamACount} · Team B: {teamBCount} · Shared Pool: {qCount} questions ·{' '}
                            {summary ? (
                              <span className="font-semibold text-emerald-300">
                                Mirrored slots active (A:[{summary.teamASlotCounts.join(', ')}] · B:[
                                {summary.teamBSlotCounts.join(', ')}] · Rotation #{summary.remainderRotationOffset}
                                {summary.exactDivisible ? ' · Exact split' : ' · Balanced ±1'})
                              </span>
                            ) : teamACount < 1 || teamBCount < 1 ? (
                              'Waiting for at least 1 player on each team (Team A & Team B).'
                            ) : qCount < maxTeamSize ? (
                              <span className="font-semibold text-rose-300">
                                Pool too small ({qCount} questions &lt; max team size {maxTeamSize}) — add questions or reduce team size.
                              </span>
                            ) : teamACount === teamBCount && qCount % teamACount === 0 ? (
                              <span className="font-semibold text-emerald-300">
                                Exact mirrored split ({qCount / teamACount} per slot on both teams) — ready to start.
                              </span>
                            ) : (
                              <span className="font-semibold text-cyan-300">
                                Balanced mirrored split ready (remainder rotates deterministically across matches).
                              </span>
                            )}
                          </p>
                        )}
                      </div>
                    );
                  })()}

                  {rosterStatus?.required && (
                    <div className="mt-4 rounded-2xl border border-cyan-400/25 bg-cyan-500/8 p-4 text-xs text-cyan-100 tabular-nums">
                      Authorized Roster Verification Active:{' '}
                      <strong>{rosterStatus.verifiedCount}</strong> /{' '}
                      <strong>{rosterStatus.totalAuthorized}</strong> students verified
                      {rosterStatus.branches.length > 0 &&
                        ` (${rosterStatus.branches.map((b) => `${b.branch}: ${b.verified}/${b.count}`).join(' · ')})`}
                    </div>
                  )}

                  {/* Active Question Preview for Host */}
                  {selectedMatch.engine.status === 'IN_PROGRESS' && liveQuestion && (
                    <div className="mt-4 rounded-2xl border border-cyan-400/25 bg-cyan-500/6 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-cyan-200">
                        <span className="font-semibold">
                          Active Q#{liveQuestion.questionIndex + 1} (
                          {liveQuestion.questionType === 'EXACT_MATCH'
                            ? 'Exact-Match Blank'
                            : 'Multiple Choice'}
                          )
                        </span>
                        <span className="font-mono tabular-nums">
                          {liveDeadlineMs
                            ? `Deadline ${new Date(liveDeadlineMs).toLocaleTimeString()}`
                            : `${liveQuestion.timeLimitSec}s limit`}
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm font-medium text-white">{liveQuestion.prompt}</p>
                    </div>
                  )}

                  {/* Lobby Reminder (Non-Auto-Start) */}
                  {selectedMatch.engine.status === 'LOBBY' && lobbyElapsedSec >= 180 && (
                    <div className="mt-4 rounded-2xl border border-amber-400/35 bg-amber-500/10 px-4 py-3 text-xs text-amber-100">
                      Waiting room reminder: Lobby has been open for{' '}
                      <span className="font-mono font-bold tabular-nums">
                        {Math.floor(lobbyElapsedSec / 60)}m {lobbyElapsedSec % 60}s
                      </span>
                      . Matches never auto-start — click <strong>Start Match</strong> when ready.
                    </div>
                  )}

                  {/* Primary Lifecycle Buttons */}
                  <div className="mt-5 flex flex-wrap items-center gap-2.5">
                    {availableCommands.map((ctrl) => (
                      <Button
                        key={ctrl.command}
                        variant={ctrl.variant}
                        disabled={busy}
                        onClick={() => {
                          if (ctrl.confirmText) {
                            setPendingConfirm(ctrl);
                          } else {
                            void sendHostCommand(ctrl.command);
                          }
                        }}
                      >
                        {ctrl.label}
                      </Button>
                    ))}

                    {['IN_PROGRESS', 'PAUSED'].includes(selectedMatch.engine.status) && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy}
                        onClick={() =>
                          void sendHostCommand('INTERRUPT_MATCH', {
                            reason: interruptReason.trim() || 'Manual interruption',
                          })
                        }
                      >
                        Mark Interrupted
                      </Button>
                    )}
                  </div>

                  {/* Inline Destructive Confirmation Bar */}
                  {pendingConfirm && (
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4">
                      <p className="text-xs font-medium text-rose-100">
                        {pendingConfirm.confirmText}
                      </p>
                      <div className="flex items-center gap-2">
                        <Button
                          size="sm"
                          variant="danger"
                          loading={busy}
                          onClick={() => void sendHostCommand(pendingConfirm.command)}
                        >
                          Confirm {pendingConfirm.label}
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setPendingConfirm(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Interrupted Recovery Controls */}
                  {selectedMatch.engine.status === 'INTERRUPTED' && (
                    <div className="mt-5 rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4">
                      <p className="text-sm font-bold text-rose-100">
                        Match Interrupted — Select Authoritative Recovery Action
                      </p>
                      <p className="mt-1 text-xs text-rose-200/80">
                        Reason: {selectedMatch.engine.interruptedReason ?? 'Reported interruption'}
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Button
                          size="sm"
                          variant="emerald"
                          disabled={busy}
                          onClick={() =>
                            void sendHostCommand('RECOVER_MATCH', {
                              recoveryAction: 'RESUME_ROUND',
                            })
                          }
                        >
                          Resume Interrupted Round
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            void sendHostCommand('RECOVER_MATCH', {
                              recoveryAction: 'CLOSE_ROUND_AND_CONTINUE',
                            })
                          }
                        >
                          Close Round & Continue
                        </Button>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={busy}
                          onClick={() =>
                            void sendHostCommand('RECOVER_MATCH', {
                              recoveryAction: 'END_MATCH',
                            })
                          }
                        >
                          End Match Now
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Custom Mode Navigation Jump */}
                  {selectedMatch.engine.mode === 'CUSTOM' &&
                    selectedMatch.engine.gameType === 'LIVE_QUIZ' &&
                    selectedMatch.engine.status === 'IN_PROGRESS' && (
                      <div className="mt-5 flex flex-wrap items-end gap-3 rounded-2xl border border-amber-400/25 bg-amber-500/8 p-4">
                        <div className="w-48">
                          <label className="mb-1 block text-xs font-medium text-amber-200">
                            Custom Jump to Question
                          </label>
                          <select
                            value={jumpQuestionIdx}
                            onChange={(e) => setJumpQuestionIdx(Number(e.target.value))}
                            className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-white"
                          >
                            {Array.from(
                              { length: selectedMatch.engine.questionCount },
                              (_, idx) => (
                                <option key={idx} value={idx}>
                                  Question #{idx + 1}
                                </option>
                              ),
                            )}
                          </select>
                        </div>
                        <Button
                          size="sm"
                          variant="amber"
                          disabled={busy}
                          onClick={() =>
                            void sendHostCommand('NEXT_QUESTION', {
                              questionIndex: jumpQuestionIdx,
                            })
                          }
                        >
                          Jump to Q#{jumpQuestionIdx + 1}
                        </Button>
                      </div>
                    )}
                </section>

                {/* Live Tug of War 3D Rope */}
                {selectedMatch.engine.tugState && (
                  <TugOfWarRope3D
                    tugState={selectedMatch.engine.tugState}
                    participants={participants}
                    matchStatus={selectedMatch.engine.status}
                  />
                )}

                {/* QR Check-in + Participant Roster Grid */}
                <div className="grid gap-6 lg:grid-cols-[320px_1fr]">
                  <section className="surface-panel flex flex-col items-center justify-center rounded-3xl p-6">
                    <h3 className="mb-4 font-display text-base font-bold text-white">
                      Student Lobby QR
                    </h3>
                    <QrCodeCard url={joinUrl} matchId={selectedMatch.engine.matchId} />
                    {['IN_PROGRESS', 'PAUSED'].includes(selectedMatch.engine.status) && (
                      <div className="mt-5 w-full border-t border-slate-800/80 pt-4">
                        <Input
                          label="Interruption note (if needed)"
                          value={interruptReason}
                          onChange={(e) => setInterruptReason(e.target.value)}
                          maxLength={200}
                        />
                      </div>
                    )}
                  </section>

                  <ParticipantManagementPanel
                    api={api}
                    matchId={selectedMatch.engine.matchId}
                    liveRefreshTick={participantRefreshTick}
                    onRevokeParticipant={handleRevokeParticipantById}
                  />
                </div>

                {/* Live Standings */}
                {leaderboard.length > 0 && (
                  <LeaderboardTable entries={leaderboard} title="Live Match Standings" />
                )}
              </>
            )}
          </div>
        )}

        {/* TAB 4: QUESTION BANK */}
        {activeTab === 'questions' && (
          <QuestionBankWorkspace
            api={api}
            onPacksChanged={(updated) => setPacks([...updated])}
            onUsePackInMatch={(pack) => {
              setWizardInitialPackId(pack.packId);
              setActiveTab('create');
              setNotice(`Loaded "${pack.title}" (${pack.questions.length} questions) into Setup Wizard.`);
            }}
          />
        )}

        {/* TAB 5: RESULTS & ARCHIVE */}
        {activeTab === 'students' && <StudentRegistryWorkspace api={api} />}

        {activeTab === 'archive' && (
          <div className="space-y-6">
            <section className="surface-panel rounded-3xl p-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="font-display text-xl font-bold text-white">
                    Results & Permanent DynamoDB Archive
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    Inspect authoritative publication state and Durable Object archive outbox
                    delivery to Amazon DynamoDB.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Select competition to inspect archive"
                    value={selectedMatch?.engine.matchId ?? ''}
                    onChange={(e) => {
                      if (e.target.value) void openMatch(e.target.value, 'archive');
                    }}
                    className="rounded-xl border border-slate-700/80 bg-[#080d1d] px-3 py-2 text-xs text-white outline-none focus:border-cyan-400"
                  >
                    <option value="">Select a match…</option>
                    {matches.map((m) => (
                      <option key={m.matchId} value={m.matchId}>
                        {m.title} ({formatMatchStatus(m.status)})
                      </option>
                    ))}
                  </select>
                  {selectedMatch && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void loadArchiveStatus(selectedMatch.engine.matchId)}
                      leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
                    >
                      Refresh Outbox
                    </Button>
                  )}
                </div>
              </div>

              {selectedMatch ? (
                <div className="mt-6 grid gap-5 lg:grid-cols-2">
                  {/* Match Summary & Publish */}
                  <div className="rounded-2xl border border-slate-800 bg-[#080d1d] p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-cyan-300">Match Publication</span>
                      <StatusBadge
                        label={selectedMatch.engine.resultsPublished ? 'Published' : 'Unpublished'}
                        tone={selectedMatch.engine.resultsPublished ? 'emerald' : 'amber'}
                      />
                    </div>
                    <h3 className="font-display text-lg font-bold text-white">
                      {selectedMatch.engine.title}
                    </h3>
                    <dl className="grid grid-cols-2 gap-3 pt-2 text-xs">
                      <div>
                        <dt className="text-slate-400">Status</dt>
                        <dd className="mt-0.5 font-semibold text-white">
                          {formatMatchStatus(selectedMatch.engine.status)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-400">Reveal Policy</dt>
                        <dd className="mt-0.5 font-semibold text-white">
                          {formatRevealPolicy(selectedMatch.engine.resultRevealPolicy)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-400">Published Version</dt>
                        <dd className="mt-0.5 font-mono text-white tabular-nums">
                          v{selectedMatch.engine.publishedVersion}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-slate-400">Ended At</dt>
                        <dd className="mt-0.5 text-slate-200 tabular-nums">
                          {formatTimestamp(selectedMatch.registry.endedAtMs)}
                        </dd>
                      </div>
                    </dl>

                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      {selectedMatch.engine.status === 'COMPLETED' &&
                        !selectedMatch.engine.resultsPublished && (
                          <Button
                            variant="primary"
                            size="sm"
                            loading={busy}
                            onClick={() => void sendHostCommand('PUBLISH_RESULTS')}
                          >
                            Publish Official Results
                          </Button>
                        )}
                      {['COMPLETED', 'CANCELLED'].includes(selectedMatch.engine.status) && (
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => setDeleteTarget(selectedMatch.registry)}
                          leftIcon={<Trash2 className="h-3.5 w-3.5" />}
                        >
                          Delete Competition
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* DynamoDB Outbox Telemetry */}
                  <div className="rounded-2xl border border-slate-800 bg-[#080d1d] p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-2 text-xs font-semibold text-violet-300">
                        <Database className="h-4 w-4" />
                        DynamoDB Archive Outbox
                      </span>
                      {archiveOutbox ? (
                        <StatusBadge
                          label={archiveOutbox.status}
                          tone={
                            archiveOutbox.status === 'COMPLETED'
                              ? 'emerald'
                              : archiveOutbox.status === 'PERMANENT_FAILURE'
                                ? 'rose'
                                : 'amber'
                          }
                        />
                      ) : (
                        <StatusBadge label="Not Enqueued" tone="neutral" />
                      )}
                    </div>

                    {archiveOutbox ? (
                      <dl className="grid grid-cols-2 gap-3 text-xs">
                        <div>
                          <dt className="text-slate-400">Archive Attempts</dt>
                          <dd className="mt-0.5 font-mono text-white tabular-nums">
                            {archiveOutbox.attempts}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-400">Publish Sync</dt>
                          <dd className="mt-0.5 font-mono text-white">
                            {archiveOutbox.publish_sync_status} ({archiveOutbox.publish_sync_attempts})
                          </dd>
                        </div>
                        <div className="col-span-2">
                          <dt className="text-slate-400">Archive Digest (SHA-256)</dt>
                          <dd className="mt-0.5 truncate font-mono text-[11px] text-cyan-200">
                            {archiveOutbox.archive_digest}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-400">Completed At</dt>
                          <dd className="mt-0.5 text-slate-200 tabular-nums">
                            {formatTimestamp(archiveOutbox.completed_at_ms)}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-slate-400">Last Error / Next Retry</dt>
                          <dd className="mt-0.5 text-slate-200 tabular-nums">
                            {archiveOutbox.last_error_code ?? 'None'} ·{' '}
                            {formatTimestamp(archiveOutbox.next_retry_at_ms)}
                          </dd>
                        </div>
                      </dl>
                    ) : (
                      <p className="text-xs leading-relaxed text-slate-400">
                        No archive outbox record yet. Completed matches enqueue automatically into
                        Durable Object SQLite and retry asynchronously via Cloudflare Alarms until
                        archived in Amazon DynamoDB.
                      </p>
                    )}

                    <p className="border-t border-slate-800/80 pt-3 text-[11px] leading-relaxed text-slate-400">
                      Retries run automatically via Durable Object Alarms; failed archives never
                      erase live match results.
                    </p>
                    {archiveOutbox && archiveOutbox.status !== 'COMPLETED' && (
                      <div className="pt-1">
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={busy}
                          onClick={() => void handleRetryArchive()}
                        >
                          Retry Archive Now
                        </Button>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <p className="mt-6 rounded-2xl border border-dashed border-slate-800 p-8 text-center text-xs text-slate-400">
                  Select a competition above to inspect its publication state and DynamoDB archive
                  outbox status.
                </p>
              )}
            </section>

            {selectedMatch?.engine.tugState && (
              <TugOfWarRope3D
                tugState={selectedMatch.engine.tugState}
                participants={participants}
                matchStatus={selectedMatch.engine.status}
              />
            )}

            {selectedMatch && (() => {
              const resultsState = classifyAdminMatchResultsState({
                matchStatus: selectedMatch.engine.status,
                loadingDetails: busy,
                loadingArchive,
                leaderboardCount: leaderboard.length,
                archiveOutbox,
              });

              if (resultsState === 'available') {
                return (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                      <span className="text-xs font-semibold text-emerald-300">
                        Participant Standings ({leaderboard.length})
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => exportResults('csv')}
                        >
                          Export CSV
                        </Button>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => exportResults('json')}
                        >
                          Export JSON
                        </Button>
                        <StatusBadge label="Results Available" tone="emerald" />
                      </div>
                    </div>
                    <LeaderboardTable entries={leaderboard} title="Final Match Standings" />
                  </div>
                );
              }

              if (resultsState === 'loading') {
                return (
                  <section className="surface-panel rounded-3xl p-6">
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="font-display text-base font-bold text-white">
                        Participant Standings
                      </h3>
                      <StatusBadge label="Results Loading" tone="cyan" />
                    </div>
                    <p className="mt-3 text-xs text-slate-400">
                      Loading match details and DynamoDB archive outbox status from the Worker…
                    </p>
                  </section>
                );
              }

              if (resultsState === 'archive_pending') {
                return (
                  <section className="surface-panel rounded-3xl p-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h3 className="font-display text-base font-bold text-white">
                        Participant Standings
                      </h3>
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge label="Archive Pending" tone="amber" />
                        <StatusBadge label="Standings Unavailable via HTTP" tone="neutral" />
                      </div>
                    </div>
                    <p className="mt-3 text-xs leading-relaxed text-slate-300">
                      This match&apos;s permanent archive write to Amazon DynamoDB is still in
                      progress ({archiveOutbox?.status}). Final results are durably stored in the
                      GameRoom Durable Object, and the current{' '}
                      <code className="font-mono text-slate-200">GET /api/matches/:matchId</code>{' '}
                      endpoint does not return historical participant leaderboard rows once the live
                      host socket closes.
                    </p>
                  </section>
                );
              }

              if (resultsState === 'unavailable_backend') {
                return (
                  <section className="surface-panel rounded-3xl p-6">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h3 className="font-display text-base font-bold text-white">
                        Participant Standings
                      </h3>
                      <StatusBadge label="Unavailable from Current Backend" tone="neutral" />
                    </div>
                    <p className="mt-3 text-xs leading-relaxed text-slate-300">
                      Historical participant standings are not exposed by the current Worker HTTP
                      API (<code className="font-mono text-slate-200">GET /api/matches/:matchId</code>{' '}
                      returns match metadata and Tug of War team summary only, and DynamoDB read
                      endpoints are not yet deployed). No placeholder standings are fabricated here.
                    </p>
                  </section>
                );
              }

              return (
                <section className="surface-panel rounded-3xl p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="font-display text-base font-bold text-white">
                      Participant Standings
                    </h3>
                    <StatusBadge label="Match In Progress / Waiting" tone="cyan" />
                  </div>
                  <p className="mt-3 text-xs leading-relaxed text-slate-400">
                    Standings populate automatically via the live Host WebSocket once participants
                    join and submit answers.
                  </p>
                </section>
              );
            })()}

            {/* Question-Level Performance Breakdown */}
            {selectedMatch && resultQuestions.length > 0 && (
              <section className="surface-panel rounded-3xl p-6 space-y-4">
                <div>
                  <h3 className="font-display text-base font-bold text-white">
                    Question-Level Performance Breakdown
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Authoritative answer accuracy and average response duration per question.
                  </p>
                </div>
                <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#070c1b]">
                  <table className="w-full min-w-[600px] text-left text-xs">
                    <thead className="border-b border-slate-800 text-[10px] uppercase tracking-wider text-slate-400">
                      <tr>
                        <th className="px-3.5 py-2.5">#</th>
                        <th className="px-3.5 py-2.5">Prompt</th>
                        <th className="px-3.5 py-2.5">Answered</th>
                        <th className="px-3.5 py-2.5">Correct</th>
                        <th className="px-3.5 py-2.5">Accuracy</th>
                        <th className="px-3.5 py-2.5">Avg Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70 text-slate-200">
                      {resultQuestions.map((q) => {
                        const answered = q.answeredCount ?? 0;
                        const correct = q.correctCount ?? 0;
                        const pct = answered > 0 ? Math.round((correct / answered) * 100) : 0;
                        return (
                          <tr key={q.questionId} className="hover:bg-slate-900/50">
                            <td className="px-3.5 py-2.5 font-mono text-cyan-300">
                              Q{q.questionIndex + 1}
                            </td>
                            <td className="max-w-md px-3.5 py-2.5">
                              <p className="line-clamp-2 font-medium text-white">{q.prompt}</p>
                              {q.topic && (
                                <span className="text-[10px] text-slate-400">{q.topic}</span>
                              )}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono tabular-nums">{answered}</td>
                            <td className="px-3.5 py-2.5 font-mono text-emerald-300 tabular-nums">
                              {correct}
                            </td>
                            <td className="px-3.5 py-2.5 font-mono tabular-nums">
                              <span
                                className={
                                  pct >= 70
                                    ? 'text-emerald-300'
                                    : pct >= 40
                                      ? 'text-amber-300'
                                      : 'text-rose-300'
                                }
                              >
                                {answered > 0 ? `${pct}%` : '—'}
                              </span>
                            </td>
                            <td className="px-3.5 py-2.5 font-mono text-slate-300 tabular-nums">
                              {formatDurationMs(q.avgDurationMs)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )}
          </div>
        )}
        {/* TAB 6: PASSWORD & SECURITY */}
        {activeTab === 'security' && (
          <div className="grid gap-6 lg:grid-cols-[0.95fr_1.05fr]">
            <section className="surface-panel rounded-3xl p-6">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-cyan-400/25 bg-cyan-500/12 text-cyan-300">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="font-display text-lg font-bold text-white">
                    Active Administrator Session
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    NIMBUS uses single-administrator password authentication backed by server-verified
                    8-hour HttpOnly session cookies.
                  </p>
                </div>
              </div>

              <div className="mt-5 space-y-3 rounded-2xl border border-slate-800/90 bg-[#070b18] p-4 text-xs">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">Administrator</span>
                  <span className="font-mono font-semibold text-white">
                    {adminPrincipal?.adminId ?? 'nimbus_admin'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">Role</span>
                  <StatusBadge label={adminPrincipal?.role ?? 'ADMIN'} tone="emerald" />
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">Session issued</span>
                  <span className="font-mono text-slate-200">
                    {formatTimestamp(adminPrincipal?.issuedAtMs)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-slate-400">Session expires</span>
                  <span className="font-mono text-slate-200">
                    {formatTimestamp(adminPrincipal?.expiresAtMs)}
                    {adminPrincipal ? ` (${formatRemainingExpiry(adminPrincipal.expiresAtMs)})` : ''}
                  </span>
                </div>
              </div>

              <div className="mt-5 rounded-2xl border border-amber-400/25 bg-amber-500/8 p-4 text-xs leading-relaxed text-amber-100">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                  <p>
                    Always sign out when stepping away from a shared auditorium or projector laptop.
                    Changing your password also immediately invalidates every active administrator
                    session across all browsers.
                  </p>
                </div>
              </div>

              <div className="mt-5">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => void handleSignOut()}
                  leftIcon={<LogOut className="h-4 w-4" />}
                >
                  Sign Out of Admin Console
                </Button>
              </div>
            </section>

            <section className="surface-panel rounded-3xl p-6">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-cyan-400/25 bg-cyan-500/12 text-cyan-300">
                  <KeyRound className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="font-display text-lg font-bold text-white">
                    Change Administrator Password
                  </h2>
                  <p className="mt-1 text-xs leading-relaxed text-slate-400">
                    Update the password directly from this console without terminal commands. After
                    updating, you will be redirected to sign in again.
                  </p>
                </div>
              </div>

              <form onSubmit={(e) => void handleChangePassword(e)} className="mt-5 space-y-4">
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="current-password-input"
                      className="text-xs font-medium text-slate-300"
                    >
                      Current password
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowCurrentPassword((v) => !v)}
                      aria-label={showCurrentPassword ? 'Hide current password' : 'Show current password'}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-200"
                    >
                      {showCurrentPassword ? (
                        <EyeOff className="h-3 w-3" />
                      ) : (
                        <Eye className="h-3 w-3" />
                      )}
                      {showCurrentPassword ? 'Hide' : 'Show'}
                    </button>
                  </div>
                  <input
                    id="current-password-input"
                    name="currentPassword"
                    type={showCurrentPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    required
                    maxLength={128}
                    placeholder="Enter your current password"
                    className="w-full rounded-xl border border-slate-700/80 bg-[#080d1d] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
                  />
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="new-password-input"
                      className="text-xs font-medium text-slate-300"
                    >
                      New password
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowNewPassword((v) => !v)}
                      aria-label={showNewPassword ? 'Hide new password' : 'Show new password'}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-200"
                    >
                      {showNewPassword ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                      {showNewPassword ? 'Hide' : 'Show'}
                    </button>
                  </div>
                  <input
                    id="new-password-input"
                    name="newPassword"
                    type={showNewPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    required
                    minLength={12}
                    maxLength={128}
                    placeholder="Minimum 12 characters"
                    className="w-full rounded-xl border border-slate-700/80 bg-[#080d1d] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
                  />
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    Use at least 12 characters with a mix of at least two character types (letters,
                    numbers, or symbols).
                  </p>
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="confirm-password-input"
                      className="text-xs font-medium text-slate-300"
                    >
                      Confirm new password
                    </label>
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword((v) => !v)}
                      aria-label={showConfirmPassword ? 'Hide confirm password' : 'Show confirm password'}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-slate-200"
                    >
                      {showConfirmPassword ? (
                        <EyeOff className="h-3 w-3" />
                      ) : (
                        <Eye className="h-3 w-3" />
                      )}
                      {showConfirmPassword ? 'Hide' : 'Show'}
                    </button>
                  </div>
                  <input
                    id="confirm-password-input"
                    name="confirmPassword"
                    type={showConfirmPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                    minLength={12}
                    maxLength={128}
                    placeholder="Re-enter your new password"
                    className="w-full rounded-xl border border-slate-700/80 bg-[#080d1d] px-3.5 py-2.5 text-sm text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
                  />
                </div>

                {passwordChangeError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-2xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-100"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                    <span>{passwordChangeError}</span>
                  </div>
                )}

                <div className="pt-1">
                  <Button
                    type="submit"
                    size="md"
                    loading={changingPassword}
                    leftIcon={<Lock className="h-4 w-4" />}
                  >
                    Change Password
                  </Button>
                </div>
              </form>
            </section>
          </div>
        )}
      </div>
    </AppShell>
  );
}

export default AdminAccessPage;
