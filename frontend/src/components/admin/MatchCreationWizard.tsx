import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Database,
  FileSpreadsheet,
  Layers,
  Lock,
  Plus,
  ShieldCheck,
  Shuffle,
  SlidersHorizontal,
  Sparkles,
  Swords,
  Users,
  Zap,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import {
  MatchQuestionSchema,
  type AuthorizedRosterEntry,
  type CreateMatchRequest,
  type GameType,
  type LocalQuestionPack,
  type MatchQuestionInput,
  type ScoringProfile,
} from '../../contracts/api';
import {
  SCORING_PROFILES,
  buildCreateMatchPayload,
  formatScoringProfile,
  formatTimerMode,
  selectQuestionsForMatch,
  type TimerMode,
  type TugQuestionDistributionMode,
} from '../../lib/match-rules';
import { stageStudentRosterImport, type StagedRosterImportResult } from '../../lib/roster';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';

export type WizardStep = 1 | 2 | 3;

export type VerificationMode = 'OPEN' | 'PERMANENT_REGISTRY' | 'MATCH_ROSTER';

export interface MatchCreationWizardProps {
  readonly questionPacks: readonly LocalQuestionPack[];
  readonly initialPackId?: string;
  readonly activeMatchBlocked: boolean;
  readonly activeMatchTitle?: string | null;
  readonly busy: boolean;
  readonly onOpenQuestionBank: () => void;
  readonly onCreateMatch: (payload: CreateMatchRequest) => Promise<void>;
}

function makeRequestId(): string {
  return `req_${crypto.randomUUID().replaceAll('-', '').slice(0, 14)}`;
}

const STEP_META: readonly { readonly step: WizardStep; readonly title: string; readonly subtitle: string }[] = [
  { step: 1, title: 'Configuration', subtitle: 'Format, timer, scoring & verification' },
  { step: 2, title: 'Questions', subtitle: 'Pack, count & question preview' },
  { step: 3, title: 'Review', subtitle: 'Verify rules & launch match' },
];

export function MatchCreationWizard({
  questionPacks,
  initialPackId,
  activeMatchBlocked,
  activeMatchTitle,
  busy,
  onOpenQuestionBank,
  onCreateMatch,
}: MatchCreationWizardProps) {
  const [step, setStep] = useState<WizardStep>(1);

  // Step 1: Configuration (Custom Mode only — no Competition Mode or Reveal Policy dropdown)
  const [title, setTitle] = useState('NIMBUS Live Competition');
  const [gameType, setGameType] = useState<GameType>('LIVE_QUIZ');
  const [maxParticipants, setMaxParticipants] = useState<number>(100);
  const [timerMode, setTimerMode] = useState<TimerMode>('PER_QUESTION');
  const [uniformPerQuestionSec, setUniformPerQuestionSec] = useState<string>('');
  const [wholeQuizMinutes, setWholeQuizMinutes] = useState<number>(15);
  const [scoringProfile, setScoringProfile] = useState<ScoringProfile>('ACCURACY_PLUS_SPEED');
  const [negativeMarkingPoints, setNegativeMarkingPoints] = useState<number>(100);
  const [jumbleQuestions, setJumbleQuestions] = useState<boolean>(true);
  const [tugDistributionMode, setTugDistributionMode] = useState<TugQuestionDistributionMode>('SHARED_SET');
  const [allowAnswerChange, setAllowAnswerChange] = useState<boolean>(false);
  const [allowCustomNavigation, setAllowCustomNavigation] = useState<boolean>(false);
  const [verificationMode, setVerificationMode] = useState<VerificationMode>('OPEN');
  const [stagedRoster, setStagedRoster] = useState<StagedRosterImportResult | null>(null);
  const [rosterError, setRosterError] = useState('');
  const rosterFileRef = useRef<HTMLInputElement>(null);

  // Step 2: Questions
  const [questionSource, setQuestionSource] = useState<'pack' | 'raw'>('pack');
  const [selectedPackId, setSelectedPackId] = useState<string>(
    () => initialPackId || questionPacks[0]?.packId || '',
  );
  const [requestedCount, setRequestedCount] = useState<number>(() => {
    const initial = questionPacks.find((p) => p.packId === (initialPackId || questionPacks[0]?.packId));
    return initial ? initial.questions.length : 10;
  });
  const [rawJson, setRawJson] = useState<string>('');

  // Stable requestId per creation attempt (regenerated only after successful launch or edits)
  const [requestId, setRequestId] = useState<string>(() => makeRequestId());
  const [stepError, setStepError] = useState<string>('');

  const selectedPack = useMemo(
    () => questionPacks.find((p) => p.packId === selectedPackId) ?? questionPacks[0] ?? null,
    [questionPacks, selectedPackId],
  );

  // Parse candidate questions from either selected pack or raw JSON
  const parsedPool = useMemo<{
    readonly questions: readonly MatchQuestionInput[];
    readonly error?: string;
  }>(() => {
    if (questionSource === 'pack') {
      if (!selectedPack) {
        return { questions: [], error: 'Create or import a question pack in the Question Bank first.' };
      }
      return { questions: selectedPack.questions };
    }
    const trimmed = rawJson.trim();
    if (!trimmed) {
      return { questions: [], error: 'Paste a JSON array of questions or { "questions": [...] }.' };
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { questions?: unknown }).questions)
          ? (parsed as { questions: unknown[] }).questions
          : null;
      if (!list || list.length === 0) {
        return { questions: [], error: 'JSON must contain at least one question.' };
      }
      const validated: MatchQuestionInput[] = [];
      for (let i = 0; i < list.length; i += 1) {
        const res = MatchQuestionSchema.safeParse(list[i]);
        if (!res.success) {
          const first = res.error.issues[0];
          return {
            questions: [],
            error: `Question #${i + 1}: ${first?.path.join('.') || 'field'} — ${first?.message ?? 'invalid'}`,
          };
        }
        validated.push(res.data);
      }
      return { questions: validated };
    } catch {
      return { questions: [], error: 'Invalid JSON syntax.' };
    }
  }, [questionSource, selectedPack, rawJson]);

  const subsetSelection = useMemo(
    () => selectQuestionsForMatch(parsedPool.questions, requestedCount),
    [parsedPool.questions, requestedCount],
  );

  function handleGameTypeChange(nextType: GameType): void {
    setGameType(nextType);
    setMaxParticipants(nextType === 'TUG_OF_WAR' ? 10 : 100);
    setStepError('');
    setRequestId(makeRequestId());
  }

  function handleSelectPack(packId: string): void {
    setSelectedPackId(packId);
    const pack = questionPacks.find((p) => p.packId === packId);
    if (pack) {
      setRequestedCount(pack.questions.length);
    }
    setStepError('');
    setRequestId(makeRequestId());
  }

  async function handleRosterFile(file?: File): Promise<void> {
    if (!file) return;
    setRosterError('');
    try {
      const lower = file.name.toLowerCase();
      const result = await stageStudentRosterImport({
        fileName: file.name,
        ...(lower.endsWith('.xlsx')
          ? { arrayBuffer: await file.arrayBuffer() }
          : { textContent: await file.text() }),
      });
      setStagedRoster(result);
      if (result.validEntries.length === 0) {
        setRosterError('No valid student rows found in this file. Check Student ID (IDNO) vs Roll Number.');
      }
    } catch (err) {
      setStagedRoster(null);
      setRosterError(err instanceof Error ? err.message : 'Failed to parse roster file.');
    }
  }

  function validateStep1(): string | null {
    if (!title.trim()) return 'Enter a competition title.';
    if (gameType === 'TUG_OF_WAR' && (maxParticipants < 2 || maxParticipants > 10)) {
      return 'Tug of War supports between 2 and 10 total players (maximum 5 per team).';
    }
    if (gameType === 'LIVE_QUIZ' && (maxParticipants < 1 || maxParticipants > 2000)) {
      return 'Maximum participants must be between 1 and 2,000.';
    }
    if (timerMode === 'WHOLE_QUIZ' && (wholeQuizMinutes < 1 || wholeQuizMinutes > 240)) {
      return 'Whole-quiz timer must be between 1 and 240 minutes.';
    }
    if (timerMode === 'PER_QUESTION' && uniformPerQuestionSec.trim() !== '') {
      const parsed = Number(uniformPerQuestionSec);
      if (!Number.isFinite(parsed) || parsed < 5 || parsed > 3600) {
        return 'Per-question override must be between 5 and 3,600 seconds (or leave blank to use pack timings).';
      }
    }
    if (scoringProfile === 'ACCURACY_NEGATIVE' && (negativeMarkingPoints < 0 || negativeMarkingPoints > 1000)) {
      return 'Negative marking penalty must be between 0 and 1,000 points.';
    }
    if (verificationMode === 'MATCH_ROSTER' && (!stagedRoster || stagedRoster.validEntries.length === 0)) {
      return 'Upload a valid student roster file or switch verification to Open / Permanent Student Registry.';
    }
    return null;
  }

  function validateStep2(): string | null {
    if (parsedPool.error) return parsedPool.error;
    if (!subsetSelection.ok) return subsetSelection.error ?? 'Select a valid question count.';
    return null;
  }

  function goToStep(target: WizardStep): void {
    setStepError('');
    if (target > step) {
      if (step === 1) {
        const err = validateStep1();
        if (err) {
          setStepError(err);
          return;
        }
      }
      if (target === 3) {
        const err1 = validateStep1();
        if (err1) {
          setStep(1);
          setStepError(err1);
          return;
        }
        const err2 = validateStep2();
        if (err2) {
          setStep(2);
          setStepError(err2);
          return;
        }
      }
    }
    setStep(target);
  }

  async function handleLaunch(): Promise<void> {
    setStepError('');
    const err1 = validateStep1();
    if (err1) {
      setStep(1);
      setStepError(err1);
      return;
    }
    const err2 = validateStep2();
    if (err2) {
      setStep(2);
      setStepError(err2);
      return;
    }

    const wholeQuizTimerSec =
      timerMode === 'WHOLE_QUIZ' ? Math.round(wholeQuizMinutes * 60) : null;
    const perQuestionOverride =
      timerMode === 'PER_QUESTION' && uniformPerQuestionSec.trim() !== ''
        ? Math.round(Number(uniformPerQuestionSec))
        : null;

    const authorizedRoster: readonly AuthorizedRosterEntry[] | undefined =
      verificationMode === 'MATCH_ROSTER' && stagedRoster
        ? stagedRoster.validEntries
        : undefined;

    try {
      const payload = buildCreateMatchPayload({
        requestId,
        title: title.trim(),
        gameType,
        mode: 'CUSTOM',
        // Always keep individual results private until Admin triggers global publish
        resultRevealPolicy: 'AFTER_ADMIN_PUBLISH',
        officialTimeLimitSec: 60,
        maxParticipants,
        questionDistributionMode: gameType === 'TUG_OF_WAR' ? tugDistributionMode : undefined,
        usePermanentStudentRegistry: verificationMode === 'PERMANENT_REGISTRY',
        requireRosterVerification: verificationMode === 'MATCH_ROSTER',
        authorizedRoster,
        jumbleQuestions,
        perQuestionTimeLimitOverrideSec: perQuestionOverride,
        questions: subsetSelection.selected,
        customOptions: {
          scoringProfile,
          negativeMarkingPoints: scoringProfile === 'ACCURACY_NEGATIVE' ? negativeMarkingPoints : 0,
          allowAnswerChange: gameType === 'LIVE_QUIZ' ? allowAnswerChange : false,
          allowCustomNavigation: gameType === 'LIVE_QUIZ' ? allowCustomNavigation : false,
          wholeQuizTimerSec,
        },
      });
      await onCreateMatch(payload);
      setRequestId(makeRequestId());
    } catch (err) {
      setStepError(err instanceof Error ? err.message : 'Failed to build or create competition.');
    }
  }

  const activeProfileMeta =
    SCORING_PROFILES.find((p) => p.id === scoringProfile) ?? SCORING_PROFILES[0];

  return (
    <div className="space-y-6">
      {/* 3-Step Progress Stepper */}
      <div className="rounded-3xl border border-slate-800/90 bg-[#0b1224]/90 p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-[11px] font-semibold tracking-[0.18em] text-cyan-300 uppercase">
              Competition Setup Wizard
            </p>
            <h2 className="mt-1 font-display text-2xl font-bold tracking-tight text-white">
              Create New Competition
            </h2>
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Lock className="h-3.5 w-3.5 text-cyan-300" />
            <span>Results stay private until Admin publishes</span>
          </div>
        </div>

        <ol className="mt-6 grid gap-3 sm:grid-cols-3">
          {STEP_META.map((item) => {
            const isCurrent = step === item.step;
            const isComplete = step > item.step;
            return (
              <li key={item.step}>
                <button
                  type="button"
                  onClick={() => goToStep(item.step)}
                  className={[
                    'flex w-full items-center gap-3.5 rounded-2xl border px-4 py-3.5 text-left transition-all',
                    isCurrent
                      ? 'border-cyan-400/70 bg-cyan-500/12 text-white shadow-[0_0_24px_rgba(34,211,238,0.12)]'
                      : isComplete
                        ? 'border-emerald-400/40 bg-emerald-500/8 text-emerald-100 hover:border-emerald-400/60'
                        : 'border-slate-800 bg-[#070d1c]/80 text-slate-400 hover:border-slate-700 hover:text-slate-200',
                  ].join(' ')}
                >
                  <span
                    className={[
                      'grid h-8 w-8 shrink-0 place-items-center rounded-xl font-mono text-xs font-bold',
                      isCurrent
                        ? 'bg-cyan-400 text-slate-950'
                        : isComplete
                          ? 'bg-emerald-400/20 text-emerald-300'
                          : 'bg-slate-800 text-slate-400',
                    ].join(' ')}
                  >
                    {isComplete ? <CheckCircle2 className="h-4 w-4" /> : item.step}
                  </span>
                  <span className="min-w-0">
                    <span className="block font-display text-sm font-semibold">
                      {item.step}. {item.title}
                    </span>
                    <span className="block truncate text-[11px] opacity-75">{item.subtitle}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      </div>

      {activeMatchBlocked && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-400/40 bg-amber-500/10 p-4 text-xs text-amber-100">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div>
            <p className="font-semibold">An active competition is currently running</p>
            <p className="mt-0.5 text-amber-100/85">
              {activeMatchTitle ? `"${activeMatchTitle}"` : 'Another match'} is still active. Only one
              live match can run at a time — finish or cancel it before launching a new competition.
            </p>
          </div>
        </div>
      )}

      {stepError && (
        <div
          role="alert"
          className="flex items-start gap-2.5 rounded-2xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-100"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
          <span>{stepError}</span>
        </div>
      )}

      {/* STEP 1: CONFIGURATION */}
      {step === 1 && (
        <div className="space-y-6 rounded-3xl border border-slate-800/90 bg-[#0b1224]/90 p-5 sm:p-7">
          {/* Title & Format */}
          <div className="grid gap-5 lg:grid-cols-12">
            <div className="lg:col-span-6">
              <Input
                label="Competition Title"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={160}
                placeholder="e.g. RGUKT Ongole Algorithms Round 1"
                hint="Displayed on the student join screen, projector stage, and archive."
              />
            </div>
            <div className="lg:col-span-6">
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Maximum Participants
              </label>
              <div className="flex items-center gap-3">
                <input
                  type="number"
                  min={gameType === 'TUG_OF_WAR' ? 2 : 1}
                  max={gameType === 'TUG_OF_WAR' ? 10 : 2000}
                  value={maxParticipants}
                  onChange={(e) => setMaxParticipants(Number(e.target.value) || 0)}
                  className="w-36 rounded-xl border border-slate-700/80 bg-[#070c1b] px-3.5 py-2.5 font-mono text-sm text-white tabular-nums outline-none focus:border-cyan-400"
                />
                <p className="text-xs text-slate-400">
                  {gameType === 'TUG_OF_WAR'
                    ? 'Strict cap: up to 5 players per team (10 players total).'
                    : 'Configured limit enforced by the GameRoom server.'}
                </p>
              </div>
            </div>
          </div>

          {/* Game Type Selector */}
          <div>
            <p className="mb-2.5 text-xs font-medium text-slate-300">Competition Format</p>
            <div className="grid gap-3.5 md:grid-cols-2">
              <button
                type="button"
                onClick={() => handleGameTypeChange('LIVE_QUIZ')}
                className={[
                  'rounded-2xl border p-4 text-left transition-all',
                  gameType === 'LIVE_QUIZ'
                    ? 'border-cyan-400/70 bg-cyan-500/12 text-white'
                    : 'border-slate-800 bg-[#070d1c] text-slate-300 hover:border-slate-700',
                ].join(' ')}
              >
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 font-display text-base font-bold">
                    <Zap className="h-4 w-4 text-cyan-300" />
                    Live Quiz
                  </span>
                  <span className="font-mono text-[11px] text-cyan-300">Individual</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                  Synchronized individual competition with host-paced rounds, authoritative server
                  timers, live leaderboard ranking, and private post-match review.
                </p>
              </button>

              <button
                type="button"
                onClick={() => handleGameTypeChange('TUG_OF_WAR')}
                className={[
                  'rounded-2xl border p-4 text-left transition-all',
                  gameType === 'TUG_OF_WAR'
                    ? 'border-amber-400/70 bg-amber-500/12 text-white'
                    : 'border-slate-800 bg-[#070d1c] text-slate-300 hover:border-slate-700',
                ].join(' ')}
              >
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 font-display text-base font-bold">
                    <Swords className="h-4 w-4 text-amber-300" />
                    Tug of War
                  </span>
                  <span className="font-mono text-[11px] text-amber-300">Team A vs Team B</span>
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                  Two teams (1–5 players each, max 10 total). Backend scoring governs live rope
                  tension across all four scoring profiles.
                </p>
              </button>
            </div>
          </div>

          {/* Timer Mode: Strictly 2 Options */}
          <div className="border-t border-slate-800/80 pt-5">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-cyan-300" />
              <h3 className="font-display text-sm font-bold text-white">Timer Mode</h3>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Choose how the authoritative server deadline governs this competition.
            </p>

            <div className="mt-3 grid gap-3 md:grid-cols-2">
              <button
                type="button"
                onClick={() => setTimerMode('PER_QUESTION')}
                className={[
                  'rounded-2xl border p-4 text-left transition-all',
                  timerMode === 'PER_QUESTION'
                    ? 'border-cyan-400/70 bg-cyan-500/12 text-white'
                    : 'border-slate-800 bg-[#070d1c] text-slate-300 hover:border-slate-700',
                ].join(' ')}
              >
                <p className="font-display text-sm font-bold">Per-Question Timer</p>
                <p className="mt-1 text-xs text-slate-400">
                  Each question runs on its own countdown timer from the question pack (or an
                  optional uniform override below).
                </p>
              </button>

              <button
                type="button"
                onClick={() => setTimerMode('WHOLE_QUIZ')}
                className={[
                  'rounded-2xl border p-4 text-left transition-all',
                  timerMode === 'WHOLE_QUIZ'
                    ? 'border-cyan-400/70 bg-cyan-500/12 text-white'
                    : 'border-slate-800 bg-[#070d1c] text-slate-300 hover:border-slate-700',
                ].join(' ')}
              >
                <p className="font-display text-sm font-bold">Whole-Quiz Timer</p>
                <p className="mt-1 text-xs text-slate-400">
                  One server-authoritative match deadline for the entire competition. Match ends
                  automatically when time expires.
                </p>
              </button>
            </div>

            {timerMode === 'PER_QUESTION' ? (
              <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl border border-slate-800 bg-[#070d1c]/70 p-4">
                <label className="text-xs font-medium text-slate-300">
                  Optional uniform time per question (sec):
                </label>
                <input
                  type="number"
                  min={5}
                  max={3600}
                  placeholder="Use pack timings"
                  value={uniformPerQuestionSec}
                  onChange={(e) => setUniformPerQuestionSec(e.target.value)}
                  className="w-40 rounded-xl border border-slate-700/80 bg-[#050914] px-3 py-1.5 font-mono text-xs text-white placeholder:text-slate-500 outline-none focus:border-cyan-400"
                />
                <span className="text-[11px] text-slate-400">
                  Leave blank to keep each question&apos;s own time limit.
                </span>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl border border-cyan-400/30 bg-cyan-500/8 p-4">
                <label className="text-xs font-medium text-cyan-100">
                  Total Competition Duration (minutes):
                </label>
                <input
                  type="number"
                  min={1}
                  max={240}
                  value={wholeQuizMinutes}
                  onChange={(e) => setWholeQuizMinutes(Math.max(1, Number(e.target.value) || 1))}
                  className="w-28 rounded-xl border border-cyan-400/40 bg-[#050914] px-3 py-1.5 font-mono text-xs text-white tabular-nums outline-none focus:border-cyan-300"
                />
                <span className="font-mono text-xs text-cyan-200 tabular-nums">
                  = {wholeQuizMinutes * 60} seconds
                </span>
              </div>
            )}
          </div>

          {/* Scoring Profile: All 4 Profiles for BOTH Live Quiz & Tug of War */}
          <div className="border-t border-slate-800/80 pt-5">
            <div className="flex items-center gap-2">
              <SlidersHorizontal className="h-4 w-4 text-cyan-300" />
              <h3 className="font-display text-sm font-bold text-white">Scoring Profile</h3>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              {gameType === 'TUG_OF_WAR'
                ? 'All four scoring profiles are enforced server-side and directly drive the authoritative Tug of War rope movement.'
                : 'Enforced authoritatively by the GameRoom server for every accepted submission.'}
            </p>

            <div className="mt-3 grid gap-3 md:grid-cols-2">
              {SCORING_PROFILES.map((profile) => {
                const selected = scoringProfile === profile.id;
                return (
                  <button
                    key={profile.id}
                    type="button"
                    onClick={() => setScoringProfile(profile.id)}
                    className={[
                      'rounded-2xl border p-4 text-left transition-all',
                      selected
                        ? 'border-cyan-400/70 bg-cyan-500/12 text-white'
                        : 'border-slate-800 bg-[#070d1c] text-slate-300 hover:border-slate-700',
                    ].join(' ')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-sm font-bold">{profile.label}</span>
                      {selected && (
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-cyan-300" />
                      )}
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                      {gameType === 'TUG_OF_WAR'
                        ? profile.tugOfWarSummary
                        : profile.liveQuizSummary}
                    </p>
                    <p className="mt-2 rounded-lg bg-slate-950/70 px-2.5 py-2 text-[11px] leading-relaxed text-cyan-100/90">
                      {profile.id === 'OFFICIAL_PDF'
                        ? gameType === 'LIVE_QUIZ'
                          ? 'Example (60s question): correct at 6s = 554 pts; correct at 54s = 506 pts. Wrong / timeout = 0.'
                          : 'Example: if this question is worth 10 points, every correct answer adds 10 to the team; wrong / timeout = 0.'
                        : profile.id === 'ACCURACY_ONLY'
                          ? 'Example: a 10-point question gives +10 for correct, 0 for wrong or timeout. Speed does not change points.'
                          : profile.id === 'ACCURACY_PLUS_SPEED'
                            ? 'Example: 10 base points + 6 seconds remaining = 16 points. Faster correct answers earn more; wrong / timeout = 0.'
                            : 'Example: with a 10-point question and 2-point penalty, correct = +10 and wrong = −2. Timeout = 0.'}
                    </p>
                  </button>
                );
              })}
            </div>

            <div className="mt-3 rounded-2xl border border-cyan-400/25 bg-cyan-500/5 p-4 text-xs leading-relaxed text-slate-300">
              <p className="font-semibold text-cyan-200">How to choose</p>
              <p className="mt-1">
                {gameType === 'LIVE_QUIZ'
                  ? 'Official PDF is the Buildathon Live Quiz rule: 500 base points plus the whole seconds remaining. Accuracy Only ignores speed; Accuracy + Speed uses each question’s base points plus remaining seconds; Negative Marking deducts your configured penalty for a wrong submitted answer.'
                  : 'For Tug of War, Official PDF follows the document: each correct answer adds that question’s configured points to the team; wrong answers add zero. Accuracy + Speed and Negative Marking are optional custom variations. The rope moves from the server-calculated team score difference.'}
              </p>
              <p className="mt-2 text-slate-400">
                Tie-breaker: if total scores are equal, the player / team with the lower total answer time ranks higher.
              </p>
            </div>

            {scoringProfile === 'ACCURACY_NEGATIVE' && (
              <div className="mt-3 flex flex-wrap items-center gap-3 rounded-2xl border border-amber-400/35 bg-amber-500/8 p-4">
                <label className="text-xs font-medium text-amber-100">
                  Negative Marking Penalty (points deducted per wrong answer):
                </label>
                <input
                  type="number"
                  min={0}
                  max={1000}
                  step={0.5}
                  value={negativeMarkingPoints}
                  onChange={(e) => setNegativeMarkingPoints(Math.max(0, Number(e.target.value) || 0))}
                  className="w-28 rounded-xl border border-amber-400/40 bg-[#050914] px-3 py-1.5 font-mono text-xs text-white tabular-nums outline-none focus:border-amber-300"
                />
                <span className="text-[11px] text-amber-200/85">
                  Unanswered questions score 0; wrong answers deduct {negativeMarkingPoints} pts.
                </span>
              </div>
            )}
          </div>

          {/* Jumbling & Format-Specific Controls */}
          <div className="grid gap-4 border-t border-slate-800/80 pt-5 md:grid-cols-2">
            <label className="flex cursor-pointer items-start gap-3 rounded-2xl border border-slate-800 bg-[#070d1c] p-4">
              <input
                type="checkbox"
                checked={jumbleQuestions}
                onChange={(e) => setJumbleQuestions(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-cyan-400"
              />
              <div>
                <span className="flex items-center gap-1.5 font-display text-sm font-semibold text-white">
                  <Shuffle className="h-3.5 w-3.5 text-cyan-300" />
                  Server-Side Question Jumbling
                </span>
                <p className="mt-1 text-xs text-slate-400">
                  Cryptographically shuffles question order on the server before storing in SQLite
                  so order stays consistent across reconnects and review.
                </p>
              </div>
            </label>

            {gameType === 'TUG_OF_WAR' ? (
              <div className="rounded-2xl border border-slate-800 bg-[#070d1c] p-4">
                <p className="font-display text-sm font-semibold text-white">
                  Tug of War Question Distribution
                </p>
                <div className="mt-2.5 flex gap-2">
                  {(['SHARED_SET', 'UNIQUE_PER_PLAYER'] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setTugDistributionMode(mode)}
                      className={[
                        'flex-1 rounded-xl border px-3 py-2 text-xs font-medium transition-colors',
                        tugDistributionMode === mode
                          ? 'border-amber-400/70 bg-amber-500/15 text-amber-100'
                          : 'border-slate-700 bg-slate-950/70 text-slate-400 hover:text-white',
                      ].join(' ')}
                    >
                      {mode === 'SHARED_SET' ? 'Shared Set (All Players)' : 'Unique Per Player'}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-2.5 rounded-2xl border border-slate-800 bg-[#070d1c] p-4">
                <p className="font-display text-sm font-semibold text-white">
                  Participant Interaction Options
                </p>
                <label className="flex cursor-pointer items-center gap-2.5 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={allowAnswerChange}
                    onChange={(e) => setAllowAnswerChange(e.target.checked)}
                    className="h-4 w-4 accent-cyan-400"
                  />
                  Allow participants to change their answer before the round closes
                </label>
                <label className="flex cursor-pointer items-center gap-2.5 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={allowCustomNavigation}
                    onChange={(e) => setAllowCustomNavigation(e.target.checked)}
                    className="h-4 w-4 accent-cyan-400"
                  />
                  Enable custom question navigation by host
                </label>
              </div>
            )}
          </div>

          {/* Student Verification */}
          <div className="border-t border-slate-800/80 pt-5">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-cyan-300" />
              <h3 className="font-display text-sm font-bold text-white">
                Student Identity Verification
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Control who can join this competition using their 7-character Student ID (distinct from class Roll Number).
            </p>

            <div className="mt-3 grid gap-3 md:grid-cols-3">
              {[
                {
                  id: 'OPEN' as const,
                  label: 'Open Campus Entry',
                  desc: 'Validates 7-character Student ID format; no pre-registered roster required.',
                  icon: Users,
                },
                {
                  id: 'PERMANENT_REGISTRY' as const,
                  label: 'Permanent Registry (D1)',
                  desc: 'Verifies Student ID against the permanent campus Student Registry automatically.',
                  icon: Database,
                },
                {
                  id: 'MATCH_ROSTER' as const,
                  label: 'Match-Specific Roster',
                  desc: 'Upload a CSV, XLSX, or JSON list of authorized Student IDs for this match only.',
                  icon: FileSpreadsheet,
                },
              ].map((opt) => {
                const Icon = opt.icon;
                const active = verificationMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setVerificationMode(opt.id)}
                    className={[
                      'rounded-2xl border p-3.5 text-left transition-all',
                      active
                        ? 'border-cyan-400/70 bg-cyan-500/12 text-white'
                        : 'border-slate-800 bg-[#070d1c] text-slate-300 hover:border-slate-700',
                    ].join(' ')}
                  >
                    <span className="flex items-center gap-2 font-display text-xs font-bold">
                      <Icon className="h-3.5 w-3.5 text-cyan-300" />
                      {opt.label}
                    </span>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-400">{opt.desc}</p>
                  </button>
                );
              })}
            </div>

            {verificationMode === 'MATCH_ROSTER' && (
              <div className="mt-3 rounded-2xl border border-slate-800 bg-[#070d1c] p-4 space-y-3">
                <input
                  ref={rosterFileRef}
                  type="file"
                  accept=".xlsx,.csv,.json"
                  className="hidden"
                  onChange={(e) => {
                    void handleRosterFile(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs text-slate-300">
                    Upload authorized student list (maps <code className="font-mono">IDNO</code> to
                    Student ID; never substitutes Roll Number).
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => rosterFileRef.current?.click()}
                  >
                    Upload Roster File
                  </Button>
                </div>
                {rosterError && <p className="text-xs text-rose-300">{rosterError}</p>}
                {stagedRoster && (
                  <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/8 px-3.5 py-2.5 text-xs text-emerald-100 tabular-nums">
                    Authorized: <strong>{stagedRoster.validEntries.length}</strong> students ·
                    Duplicates skipped: {stagedRoster.duplicateRows.length} · Invalid rows:{' '}
                    {stagedRoster.invalidRows.length}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Step 1 Footer */}
          <div className="flex items-center justify-end border-t border-slate-800/80 pt-5">
            <Button
              type="button"
              variant="primary"
              onClick={() => goToStep(2)}
              rightIcon={<ArrowRight className="h-4 w-4" />}
            >
              Continue to Questions
            </Button>
          </div>
        </div>
      )}

      {/* STEP 2: QUESTIONS */}
      {step === 2 && (
        <div className="space-y-6 rounded-3xl border border-slate-800/90 bg-[#0b1224]/90 p-5 sm:p-7">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-lg font-bold text-white">
                Select Question Source & Count
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Choose a saved question pack and specify exactly how many questions to include in this competition.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setQuestionSource('pack')}
                className={[
                  'rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors',
                  questionSource === 'pack'
                    ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-100'
                    : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-white',
                ].join(' ')}
              >
                Question Pack Library
              </button>
              <button
                type="button"
                onClick={() => setQuestionSource('raw')}
                className={[
                  'rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors',
                  questionSource === 'raw'
                    ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-100'
                    : 'border-slate-700 bg-slate-950 text-slate-400 hover:text-white',
                ].join(' ')}
              >
                Paste Raw JSON
              </button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                onClick={onOpenQuestionBank}
                leftIcon={<Plus className="h-3.5 w-3.5" />}
              >
                Manage Packs
              </Button>
            </div>
          </div>

          {questionSource === 'pack' ? (
            <div className="space-y-4">
              {questionPacks.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-slate-700 p-8 text-center">
                  <Layers className="mx-auto h-8 w-8 text-slate-500" />
                  <p className="mt-2 text-sm font-medium text-white">No question packs saved yet</p>
                  <p className="mt-1 text-xs text-slate-400">
                    Open the Question Bank to create or import a CSV, Excel, or JSON pack.
                  </p>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    className="mt-4"
                    onClick={onOpenQuestionBank}
                  >
                    Open Question Bank
                  </Button>
                </div>
              ) : (
                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                  {questionPacks.map((pack) => {
                    const active = selectedPack?.packId === pack.packId;
                    return (
                      <button
                        key={pack.packId}
                        type="button"
                        onClick={() => handleSelectPack(pack.packId)}
                        className={[
                          'rounded-2xl border p-4 text-left transition-all',
                          active
                            ? 'border-cyan-400/70 bg-cyan-500/12 text-white'
                            : 'border-slate-800 bg-[#070d1c] text-slate-300 hover:border-slate-700',
                        ].join(' ')}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-display text-sm font-bold line-clamp-1">
                            {pack.title}
                          </span>
                          <span className="shrink-0 font-mono text-xs text-cyan-300 tabular-nums">
                            {pack.questions.length}Q
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-slate-400 line-clamp-1">
                          {pack.topic || 'General'}
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            <div>
              <label className="mb-1.5 block text-xs font-medium text-slate-300">
                Paste Validated NIMBUS Question JSON
              </label>
              <textarea
                rows={8}
                value={rawJson}
                onChange={(e) => setRawJson(e.target.value)}
                placeholder='{ "questions": [ { "questionId": "q_001", "orderIndex": 0, ... } ] }'
                className="w-full rounded-2xl border border-slate-700/80 bg-[#050914] p-3.5 font-mono text-xs text-slate-200 placeholder:text-slate-600 outline-none focus:border-cyan-400"
              />
            </div>
          )}

          {/* Question Count Selector with Explicit Shortage Guard */}
          <div className="rounded-2xl border border-slate-800 bg-[#070d1c] p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="font-display text-sm font-bold text-white">
                  Number of Questions to Include
                </p>
                <p className="mt-0.5 text-xs text-slate-400">
                  Available in selected source:{' '}
                  <strong className="font-mono text-white tabular-nums">
                    {parsedPool.questions.length}
                  </strong>
                  {jumbleQuestions
                    ? ' · Server will cryptographically jumble question order on match creation.'
                    : ' · Delivered in pack order.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={500}
                  value={requestedCount}
                  onChange={(e) => setRequestedCount(Number(e.target.value) || 0)}
                  aria-label="Number of questions to include"
                  className="w-24 rounded-xl border border-slate-700 bg-[#050914] px-3 py-2 font-mono text-sm font-bold text-white tabular-nums outline-none focus:border-cyan-400"
                />
                {[5, 10, 20].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={parsedPool.questions.length < preset}
                    onClick={() => setRequestedCount(preset)}
                    className="rounded-xl border border-slate-700 px-2.5 py-2 font-mono text-xs text-slate-300 transition-colors hover:border-cyan-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    {preset}Q
                  </button>
                ))}
                {parsedPool.questions.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setRequestedCount(parsedPool.questions.length)}
                    className="rounded-xl border border-cyan-400/40 bg-cyan-500/10 px-3 py-2 font-mono text-xs text-cyan-200 hover:bg-cyan-500/20"
                  >
                    All ({parsedPool.questions.length})
                  </button>
                )}
              </div>
            </div>

            {!subsetSelection.ok && (
              <div
                role="alert"
                className="mt-3 flex items-start gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                <span>{subsetSelection.error}</span>
              </div>
            )}
          </div>

          {/* Question List Preview */}
          {subsetSelection.ok && subsetSelection.selected.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>
                  Previewing <strong className="text-white">{subsetSelection.selected.length}</strong>{' '}
                  selected questions
                </span>
                <span>Server-authoritative rules · Clean schema</span>
              </div>
              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {subsetSelection.selected.map((q, idx) => (
                  <div
                    key={`${q.questionId}-${idx}`}
                    className="flex items-start justify-between gap-3 rounded-xl border border-slate-800/90 bg-[#070c1b] px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-100 line-clamp-2">
                        <span className="mr-2 font-mono text-cyan-300">#{idx + 1}</span>
                        {q.prompt}
                      </p>
                      <p className="mt-1 text-[11px] text-slate-400">
                        {q.questionType === 'EXACT_MATCH' ? 'Short Answer' : `${q.options.length} Options`}
                        {q.topic ? ` · ${q.topic}` : ''}
                      </p>
                    </div>
                    <div className="shrink-0 text-right font-mono text-[11px] text-slate-400 tabular-nums">
                      <div>
                        {timerMode === 'PER_QUESTION' && uniformPerQuestionSec.trim()
                          ? `${uniformPerQuestionSec}s`
                          : `${q.timeLimitSec}s`}
                      </div>
                      <div className="text-cyan-300">{q.basePoints} pts</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Step 2 Footer */}
          <div className="flex items-center justify-between border-t border-slate-800/80 pt-5">
            <Button
              type="button"
              variant="secondary"
              onClick={() => goToStep(1)}
              leftIcon={<ArrowLeft className="h-4 w-4" />}
            >
              Back to Configuration
            </Button>
            <Button
              type="button"
              variant="primary"
              disabled={!subsetSelection.ok}
              onClick={() => goToStep(3)}
              rightIcon={<ArrowRight className="h-4 w-4" />}
            >
              Review Competition
            </Button>
          </div>
        </div>
      )}

      {/* STEP 3: REVIEW & LAUNCH */}
      {step === 3 && (
        <div className="space-y-6 rounded-3xl border border-slate-800/90 bg-[#0b1224]/90 p-5 sm:p-7">
          <div>
            <p className="text-[11px] font-semibold tracking-[0.16em] text-emerald-300 uppercase">
              Final Pre-Launch Check
            </p>
            <h3 className="mt-1 font-display text-xl font-bold text-white">{title.trim()}</h3>
            <p className="mt-1 text-xs text-slate-400">
              Confirm all authoritative server rules below before provisioning the live GameRoom.
            </p>
          </div>

          <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div className="rounded-2xl border border-slate-800 bg-[#070d1c] p-4">
              <dt className="text-[11px] uppercase tracking-wider text-slate-400">Format</dt>
              <dd className="mt-1 font-display text-sm font-bold text-white">
                {gameType === 'LIVE_QUIZ' ? 'Live Quiz (Individual)' : 'Tug of War (Team A vs B)'}
              </dd>
              {gameType === 'TUG_OF_WAR' && (
                <dd className="mt-0.5 text-[11px] text-slate-400">
                  {tugDistributionMode === 'SHARED_SET' ? 'Shared Question Set' : 'Unique Per Player'}
                </dd>
              )}
            </div>

            <div className="rounded-2xl border border-slate-800 bg-[#070d1c] p-4">
              <dt className="text-[11px] uppercase tracking-wider text-slate-400">Timer Mode</dt>
              <dd className="mt-1 font-display text-sm font-bold text-white">
                {formatTimerMode(
                  timerMode,
                  timerMode === 'WHOLE_QUIZ' ? wholeQuizMinutes * 60 : null,
                )}
              </dd>
              {timerMode === 'PER_QUESTION' && (
                <dd className="mt-0.5 text-[11px] text-slate-400">
                  {uniformPerQuestionSec.trim()
                    ? `Uniform ${uniformPerQuestionSec}s per question`
                    : 'Uses each question’s configured time limit'}
                </dd>
              )}
            </div>

            <div className="rounded-2xl border border-slate-800 bg-[#070d1c] p-4">
              <dt className="text-[11px] uppercase tracking-wider text-slate-400">Scoring Profile</dt>
              <dd className="mt-1 font-display text-sm font-bold text-white">
                {activeProfileMeta.label}
              </dd>
              <dd className="mt-0.5 text-[11px] text-slate-400">
                {scoringProfile === 'ACCURACY_NEGATIVE'
                  ? `-${negativeMarkingPoints} pts penalty on wrong answers`
                  : formatScoringProfile(scoringProfile)}
              </dd>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-[#070d1c] p-4">
              <dt className="text-[11px] uppercase tracking-wider text-slate-400">Questions</dt>
              <dd className="mt-1 font-mono text-sm font-bold text-cyan-200 tabular-nums">
                {subsetSelection.selected.length} questions
              </dd>
              <dd className="mt-0.5 text-[11px] text-slate-400">
                {questionSource === 'pack' && selectedPack
                  ? `From "${selectedPack.title}"`
                  : 'From pasted JSON'}
                {jumbleQuestions ? ' · Server Jumbled' : ' · Pack Order'}
              </dd>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-[#070d1c] p-4">
              <dt className="text-[11px] uppercase tracking-wider text-slate-400">Capacity</dt>
              <dd className="mt-1 font-mono text-sm font-bold text-white tabular-nums">
                Max {maxParticipants} {gameType === 'TUG_OF_WAR' ? 'players (5/team)' : 'participants'}
              </dd>
              <dd className="mt-0.5 text-[11px] text-slate-400">
                {verificationMode === 'PERMANENT_REGISTRY'
                  ? 'Verified via Permanent D1 Student Registry'
                  : verificationMode === 'MATCH_ROSTER'
                    ? `Match Roster (${stagedRoster?.validEntries.length ?? 0} students)`
                    : 'Open entry (7-char Student ID format)'}
              </dd>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-[#070d1c] p-4">
              <dt className="text-[11px] uppercase tracking-wider text-slate-400">Result Privacy</dt>
              <dd className="mt-1 font-display text-sm font-bold text-emerald-300">
                Private Until Publish
              </dd>
              <dd className="mt-0.5 text-[11px] text-slate-400">
                Participants only see their own results after Admin publishes globally.
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-5">
            <Button
              type="button"
              variant="secondary"
              onClick={() => goToStep(2)}
              leftIcon={<ArrowLeft className="h-4 w-4" />}
            >
              Back to Questions
            </Button>

            <Button
              type="button"
              variant="primary"
              loading={busy}
              disabled={busy || activeMatchBlocked}
              onClick={() => void handleLaunch()}
              leftIcon={<Sparkles className="h-4 w-4" />}
            >
              {busy ? 'Provisioning GameRoom…' : 'Launch Competition'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
