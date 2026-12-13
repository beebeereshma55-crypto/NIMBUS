import type { FormEvent } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock3,
  RefreshCw,
  ShieldCheck,
  Swords,
  Trophy,
  Users,
  Wifi,
  Zap,
} from 'lucide-react';
import type { PublicMatchStatusResponse } from '../../contracts/api';
import { formatMatchStatus } from '../../lib/match-rules';
import {
  shouldShowTeamSelector,
  type ParticipantEntryIntent,
} from '../../lib/participant-entry';
import type { StoredStudentSession } from '../../lib/student-session';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { MatchTypeBadge } from '../ui/StatusBadge';

export interface ParticipantEntryViewProps {
  readonly effectiveMode: ParticipantEntryIntent;
  readonly onSelectMode: (mode: ParticipantEntryIntent) => void;
  readonly matchId: string;
  readonly onMatchIdChange: (value: string) => void;
  readonly displayName: string;
  readonly onDisplayNameChange: (value: string) => void;
  readonly studentId: string;
  readonly onStudentIdChange: (value: string) => void;
  readonly teamId: 'A' | 'B';
  readonly onTeamIdChange: (team: 'A' | 'B') => void;
  readonly previewMatch: PublicMatchStatusResponse | null;
  readonly checkingMatch: boolean;
  readonly onCheckMatch: () => void;
  readonly savedSession: StoredStudentSession | null;
  readonly onResumeSavedSession: () => void;
  readonly onDismissSavedSession: () => void;
  readonly busy: boolean;
  readonly error: string;
  readonly teamPromptNotice: string;
  readonly onSubmit: (e: FormEvent<HTMLFormElement>) => void;
}

export function ParticipantEntryView({
  effectiveMode,
  onSelectMode,
  matchId,
  onMatchIdChange,
  displayName,
  onDisplayNameChange,
  studentId,
  onStudentIdChange,
  teamId,
  onTeamIdChange,
  previewMatch,
  checkingMatch,
  onCheckMatch,
  savedSession,
  onResumeSavedSession,
  onDismissSavedSession,
  busy,
  error,
  teamPromptNotice,
  onSubmit,
}: ParticipantEntryViewProps) {
  const showTeamSelection = shouldShowTeamSelector(effectiveMode);

  return (
    <div className="space-y-6">
      {/* Interactive Mode Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div
          role="group"
          aria-label="Choose participant login mode"
          className="inline-flex w-full rounded-2xl border border-slate-800/90 bg-[#070c1b]/95 p-1.5 sm:w-auto"
        >
          <button
            type="button"
            onClick={() => onSelectMode('arena')}
            aria-pressed={effectiveMode === 'arena'}
            className={[
              'inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold whitespace-nowrap transition-all sm:flex-none',
              effectiveMode === 'arena'
                ? 'bg-cyan-400/18 text-cyan-100 shadow-[inset_0_1px_0_rgba(125,211,252,0.3)]'
                : 'text-slate-400 hover:text-slate-100',
            ].join(' ')}
          >
            <Trophy className="h-4 w-4 shrink-0" />
            <span>Enter Arena</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectMode('team')}
            aria-pressed={effectiveMode === 'team'}
            className={[
              'inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-sm font-semibold whitespace-nowrap transition-all sm:flex-none',
              effectiveMode === 'team'
                ? 'bg-amber-400/18 text-amber-100 shadow-[inset_0_1px_0_rgba(253,224,71,0.3)]'
                : 'text-slate-400 hover:text-slate-100',
            ].join(' ')}
          >
            <Swords className="h-4 w-4 shrink-0" />
            <span>Join Team</span>
          </button>
        </div>

        <p className="text-xs text-slate-400">
          {effectiveMode === 'arena'
            ? 'Live Quiz · Individual participant check-in'
            : 'Tug of War · Team A vs Team B squad check-in'}
        </p>
      </div>

      {savedSession ? (
        <div className="rounded-2xl border border-emerald-400/35 bg-emerald-500/10 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-emerald-100">
                Active session found for {savedSession.displayName}
              </p>
              <p className="mt-1 text-xs text-emerald-200/80">
                Match <span className="font-mono">{savedSession.matchId}</span>
                {savedSession.teamId ? ` · Team ${savedSession.teamId}` : ' · Live Quiz Arena'}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="emerald"
                loading={busy}
                onClick={onResumeSavedSession}
                leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
              >
                Reconnect to match
              </Button>
              <Button size="sm" variant="ghost" onClick={onDismissSavedSession}>
                Dismiss
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {!showTeamSelection ? (
        /* ==============================================================
           ENTER ARENA — LIVE QUIZ INDIVIDUAL LOGIN (CYAN PRECISION STAGE)
           ============================================================== */
        <section
          aria-label="Live Quiz participant login"
          className="surface-panel grid overflow-hidden rounded-3xl border-cyan-400/20 lg:grid-cols-[1.12fr_0.88fr]"
        >
          {/* Left Primary Check-In Form */}
          <div className="p-6 sm:p-10">
            <div className="flex items-center gap-2 text-xs font-semibold text-cyan-300">
              <Trophy className="h-3.5 w-3.5 shrink-0" />
              <span>Live Quiz · Individual Arena</span>
            </div>
            <h1 className="mt-3 font-display text-3xl font-black tracking-tight text-white sm:text-4xl">
              Enter the Live Quiz Arena
            </h1>
            <p className="mt-2.5 max-w-lg text-sm leading-relaxed text-slate-300">
              Check in with the match code from the projector. Every participant competes
              individually on synchronized server timers—no team selection needed.
            </p>

            <form onSubmit={onSubmit} className="mt-7 space-y-5">
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <Input
                    label="Match code"
                    placeholder="e.g. m_a1b2c3d4"
                    value={matchId}
                    onChange={(e) => onMatchIdChange(e.target.value.trim())}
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
                  onClick={onCheckMatch}
                >
                  Check
                </Button>
              </div>

              {previewMatch ? (
                <div className="rounded-2xl border border-cyan-400/30 bg-cyan-500/8 px-4 py-3.5">
                  <MatchTypeBadge gameType={previewMatch.gameType} mode={previewMatch.mode} />
                  <p className="mt-1.5 font-display text-base font-bold text-white">
                    {previewMatch.title}
                  </p>
                  <p className="mt-1 text-xs text-slate-300">
                    {formatMatchStatus(previewMatch.status)} · {previewMatch.questionCount} questions
                  </p>
                </div>
              ) : null}

              <div className="grid gap-5 sm:grid-cols-2">
                <Input
                  label="Display name"
                  placeholder="Name on leaderboard"
                  value={displayName}
                  onChange={(e) => onDisplayNameChange(e.target.value)}
                  required
                  maxLength={48}
                />

                <Input
                  label={
                    previewMatch?.rosterVerificationRequired
                      ? 'Authorized Student ID'
                      : '7-digit Student ID'
                  }
                  placeholder={
                    previewMatch?.rosterVerificationRequired ? 'O220321 or 2100001' : '2100001'
                  }
                  value={studentId}
                  onChange={(e) =>
                    onStudentIdChange(
                      previewMatch?.rosterVerificationRequired
                        ? e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 7)
                        : e.target.value.replace(/\D/g, '').slice(0, 7),
                    )
                  }
                  required
                  inputMode={previewMatch?.rosterVerificationRequired ? 'text' : 'numeric'}
                  pattern={
                    previewMatch?.rosterVerificationRequired
                      ? '(\\d{7}|[A-Za-z]\\d{6})'
                      : '\\d{7}'
                  }
                  maxLength={7}
                  hint={
                    previewMatch?.rosterVerificationRequired
                      ? 'Authorized IDNO / Student ID (not Roll Number) · Private to host'
                      : '7 numeric digits · Private to host'
                  }
                />
              </div>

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
                Enter Arena
              </Button>
            </form>
          </div>

          {/* Right Live Quiz Precision Broadcast Stage */}
          <aside className="relative flex flex-col justify-between overflow-hidden border-t border-slate-800/80 bg-[radial-gradient(ellipse_85%_65%_at_75%_15%,rgba(34,211,238,0.16),transparent_62%),linear-gradient(160deg,#08142b_0%,#060b19_65%,#0a1228_100%)] p-6 sm:p-9 lg:border-t-0 lg:border-l">
            <div>
              <p className="text-xs font-semibold text-cyan-300">Individual Scoring Telemetry</p>

              {/* Precision Speed-Bonus Visual Meter */}
              <div className="mt-6 rounded-2xl border border-cyan-400/20 bg-[#050a17]/85 p-5">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>Official Live Quiz Formula</span>
                  <span className="font-mono font-semibold text-cyan-300">60s / 120s</span>
                </div>

                <div className="mt-4 flex items-baseline gap-2 font-mono tabular-nums">
                  <span className="font-display text-4xl font-black text-white">500</span>
                  <span className="text-sm font-semibold text-cyan-300">+ remaining sec</span>
                </div>

                <div className="mt-4 space-y-2" aria-hidden="true">
                  <div className="h-2 overflow-hidden rounded-full bg-slate-800/90">
                    <div className="h-full w-4/5 rounded-full bg-gradient-to-r from-cyan-400 via-sky-400 to-indigo-400" />
                  </div>
                  <div className="flex justify-between font-mono text-[11px] text-slate-400 tabular-nums">
                    <span>Faster answer</span>
                    <span>Higher speed bonus</span>
                  </div>
                </div>
              </div>

              <dl className="mt-6 grid grid-cols-2 gap-4 border-t border-slate-800/80 pt-5 text-xs">
                <div>
                  <dt className="text-slate-400">Arena capacity</dt>
                  <dd className="mt-1 font-display text-lg font-bold text-white tabular-nums">
                    500 Solo
                  </dd>
                </div>
                <div>
                  <dt className="text-slate-400">Tie-breaker</dt>
                  <dd className="mt-1 font-display text-lg font-bold text-white">
                    Lowest time
                  </dd>
                </div>
              </dl>
            </div>

            <div className="mt-8 space-y-3 border-t border-slate-800/80 pt-5 text-xs text-slate-300">
              <p className="flex items-center gap-2.5">
                <Zap className="h-4 w-4 shrink-0 text-cyan-300" />
                One shared question live for every player at once
              </p>
              <p className="flex items-center gap-2.5">
                <Clock3 className="h-4 w-4 shrink-0 text-sky-300" />
                Server-authoritative clock and instant rank updates
              </p>
              <p className="flex items-center gap-2.5">
                <Wifi className="h-4 w-4 shrink-0 text-emerald-300" />
                Automatic reconnect restores your live round state
              </p>
            </div>
          </aside>
        </section>
      ) : (
        /* ==============================================================
           JOIN TEAM — TUG OF WAR SQUAD DRAFT LOGIN (DUAL CYAN/AMBER DECK)
           ============================================================== */
        <section
          aria-label="Tug of War team login"
          className="surface-panel overflow-hidden rounded-3xl border-amber-400/20"
        >
          {/* Top Versus Battle Stage Header with Live Interactive Rope Preview */}
          <div className="tug-pit-floor relative border-b border-slate-800/85 px-6 py-7 sm:px-10 sm:py-8">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="max-w-xl">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-300">
                  <Swords className="h-3.5 w-3.5 shrink-0" />
                  <span>Tug of War · Head-to-Head Team Draft</span>
                </div>
                <h1 className="mt-2.5 font-display text-3xl font-black tracking-tight text-white sm:text-4xl">
                  Pick your side and pull for victory
                </h1>
                <p className="mt-2 text-sm text-slate-300">
                  Choose Team A or Team B below. Every correct answer from your squad adds team
                  points and pulls the arena rope toward your anchor.
                </p>
              </div>

              <div className="text-left sm:text-right">
                <p className="text-xs text-slate-400">Squad format</p>
                <p className="mt-0.5 font-display text-base font-bold text-white tabular-nums">
                  1–5 players per side
                </p>
              </div>
            </div>

            {/* Interactive Dimensional Rope Tension Preview */}
            <div className="mt-6 rounded-2xl border border-slate-800/90 bg-[#060a17]/85 px-4 py-4 sm:px-6">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className={teamId === 'A' ? 'text-cyan-300' : 'text-slate-400'}>
                  Team A Anchor {teamId === 'A' ? '· Selected' : ''}
                </span>
                <span className="hidden text-[11px] font-normal text-slate-500 sm:inline">
                  Center Line
                </span>
                <span className={teamId === 'B' ? 'text-amber-300' : 'text-slate-400'}>
                  {teamId === 'B' ? 'Selected · ' : ''}Team B Anchor
                </span>
              </div>

              <div className="relative mt-3 h-3 rounded-full bg-slate-900" aria-hidden="true">
                <div className="absolute inset-y-0 left-0 w-1/2 rounded-l-full bg-gradient-to-r from-cyan-400/45 to-transparent" />
                <div className="absolute inset-y-0 right-0 w-1/2 rounded-r-full bg-gradient-to-l from-amber-400/45 to-transparent" />
                <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-slate-600/80" />
                <div
                  className={[
                    'tug-knot-smooth absolute top-1/2 h-5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-md border',
                    teamId === 'A'
                      ? 'left-[34%] border-cyan-200 bg-cyan-400 shadow-[0_0_16px_rgba(34,211,238,0.65)]'
                      : 'left-[66%] border-amber-200 bg-amber-400 shadow-[0_0_16px_rgba(251,191,36,0.65)]',
                  ].join(' ')}
                />
              </div>
            </div>
          </div>

          {/* Lower Split Body: Left Team Draft Cards + Right Squad Registration Form */}
          <form onSubmit={onSubmit} className="grid lg:grid-cols-[0.94fr_1.06fr]">
            {/* Left Column: Tactile Team A / Team B Draft Selector */}
            <div className="flex flex-col justify-between border-b border-slate-800/80 bg-[#070c1b]/65 p-6 sm:p-8 lg:border-r lg:border-b-0">
              <div>
                <p className="text-xs font-semibold text-slate-300">
                  Step 1 · Choose your team{' '}
                  <span className="font-normal text-slate-400">(max 5 per team)</span>
                </p>

                {teamPromptNotice ? (
                  <div
                    role="status"
                    className="mt-3 rounded-xl border border-amber-400/40 bg-amber-500/12 px-3.5 py-2.5 text-xs text-amber-100"
                  >
                    {teamPromptNotice}
                  </div>
                ) : null}

                <div className="mt-4 grid gap-3.5 sm:grid-cols-2 lg:grid-cols-1">
                  <button
                    type="button"
                    onClick={() => onTeamIdChange('A')}
                    aria-pressed={teamId === 'A'}
                    className={[
                      'group flex min-h-[108px] w-full flex-col justify-between rounded-2xl border p-4 text-left transition-all',
                      teamId === 'A'
                        ? 'border-cyan-400/75 bg-gradient-to-br from-cyan-500/20 via-cyan-500/8 to-[#070d1e] shadow-[inset_0_1px_0_rgba(125,211,252,0.28)]'
                        : 'border-slate-800 bg-[#080e1f] hover:border-cyan-400/35 hover:bg-[#0b1329]',
                    ].join(' ')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-lg font-extrabold text-white">Team A</span>
                      <span
                        className={[
                          'inline-flex items-center gap-1.5 text-xs font-semibold',
                          teamId === 'A' ? 'text-cyan-300' : 'text-slate-500',
                        ].join(' ')}
                      >
                        {teamId === 'A' ? (
                          <>
                            <CheckCircle2 className="h-4 w-4" />
                            <span>Selected</span>
                          </>
                        ) : (
                          <span>Left anchor</span>
                        )}
                      </span>
                    </div>
                    <p className="mt-3 text-xs leading-relaxed text-slate-300">
                      Cyan squad · Pulls the arena rope left on every correct answer.
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => onTeamIdChange('B')}
                    aria-pressed={teamId === 'B'}
                    className={[
                      'group flex min-h-[108px] w-full flex-col justify-between rounded-2xl border p-4 text-left transition-all',
                      teamId === 'B'
                        ? 'border-amber-400/75 bg-gradient-to-br from-amber-500/20 via-amber-500/8 to-[#120e17] shadow-[inset_0_1px_0_rgba(253,224,71,0.28)]'
                        : 'border-slate-800 bg-[#080e1f] hover:border-amber-400/35 hover:bg-[#121121]',
                    ].join(' ')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-lg font-extrabold text-white">Team B</span>
                      <span
                        className={[
                          'inline-flex items-center gap-1.5 text-xs font-semibold',
                          teamId === 'B' ? 'text-amber-300' : 'text-slate-500',
                        ].join(' ')}
                      >
                        {teamId === 'B' ? (
                          <>
                            <CheckCircle2 className="h-4 w-4" />
                            <span>Selected</span>
                          </>
                        ) : (
                          <span>Right anchor</span>
                        )}
                      </span>
                    </div>
                    <p className="mt-3 text-xs leading-relaxed text-slate-300">
                      Amber squad · Pulls the arena rope right on every correct answer.
                    </p>
                  </button>
                </div>
              </div>

              <div className="mt-6 space-y-2.5 border-t border-slate-800/80 pt-5 text-xs text-slate-400">
                <p className="flex items-center gap-2">
                  <Users className="h-4 w-4 shrink-0 text-amber-300" />
                  Independently shuffled question order for every teammate
                </p>
                <p className="flex items-center gap-2">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-cyan-300" />
                  Server enforces team caps and aggregate answer-time tie-breaks
                </p>
              </div>
            </div>

            {/* Right Column: Squad Registration Fields */}
            <div className="p-6 sm:p-8">
              <p className="text-xs font-semibold text-slate-300">
                Step 2 · Enter match &amp; student details
              </p>

              <div className="mt-4 space-y-5">
                <div className="flex items-end gap-2">
                  <div className="flex-1">
                    <Input
                      label="Match code"
                      placeholder="e.g. m_tug01"
                      value={matchId}
                      onChange={(e) => onMatchIdChange(e.target.value.trim())}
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
                    onClick={onCheckMatch}
                  >
                    Check
                  </Button>
                </div>

                {previewMatch ? (
                  <div className="rounded-2xl border border-amber-400/30 bg-amber-500/8 px-4 py-3.5">
                    <MatchTypeBadge gameType={previewMatch.gameType} mode={previewMatch.mode} />
                    <p className="mt-1.5 font-display text-base font-bold text-white">
                      {previewMatch.title}
                    </p>
                    <p className="mt-1 text-xs text-slate-300">
                      {formatMatchStatus(previewMatch.status)} · {previewMatch.questionCount}{' '}
                      questions
                    </p>
                  </div>
                ) : null}

                <Input
                  label="Display name"
                  placeholder="Teammate name shown in squad roster"
                  value={displayName}
                  onChange={(e) => onDisplayNameChange(e.target.value)}
                  required
                  maxLength={48}
                />

                <Input
                  label={
                    previewMatch?.rosterVerificationRequired
                      ? 'Authorized Student ID'
                      : '7-digit Student ID'
                  }
                  placeholder={
                    previewMatch?.rosterVerificationRequired ? 'O220321 or 2100001' : '2100001'
                  }
                  value={studentId}
                  onChange={(e) =>
                    onStudentIdChange(
                      previewMatch?.rosterVerificationRequired
                        ? e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 7)
                        : e.target.value.replace(/\D/g, '').slice(0, 7),
                    )
                  }
                  required
                  inputMode={previewMatch?.rosterVerificationRequired ? 'text' : 'numeric'}
                  pattern={
                    previewMatch?.rosterVerificationRequired
                      ? '(\\d{7}|[A-Za-z]\\d{6})'
                      : '\\d{7}'
                  }
                  maxLength={7}
                  hint={
                    previewMatch?.rosterVerificationRequired
                      ? 'Authorized IDNO / Student ID (not Roll Number). Never shown publicly.'
                      : 'Exactly 7 numeric digits. Never shown to other students.'
                  }
                />

                {error ? (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-xs text-rose-200"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{error}</span>
                  </div>
                ) : null}

                <div className="pt-1">
                  <Button
                    type="submit"
                    size="lg"
                    variant={teamId === 'A' ? 'primary' : 'amber'}
                    fullWidth
                    loading={busy}
                    rightIcon={<ArrowRight className="h-4 w-4" />}
                  >
                    {`Join Team ${teamId}`}
                  </Button>
                </div>
              </div>
            </div>
          </form>
        </section>
      )}
    </div>
  );
}
