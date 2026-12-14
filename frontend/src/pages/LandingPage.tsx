import {
  ArrowRight,
  ArrowUpRight,
  Clock3,
  Lock,
  MonitorPlay,
  ShieldCheck,
  Swords,
  Trophy,
  Wifi,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';

export function LandingPage() {
  return (
    <AppShell>
      <div className="space-y-12 sm:space-y-16">
        {/* Hero Arena Stage with Custom Architectural Artwork */}
        <section className="surface-stage relative isolate overflow-hidden rounded-3xl">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#050814] via-[#050814]/88 to-[#050814]/45"
          />
          <img
            src="/images/nimbus-hero-arena.jpg"
            alt=""
            aria-hidden="true"
            referrerPolicy="no-referrer"
            className="pointer-events-none absolute inset-0 -z-10 h-full w-full object-cover object-center opacity-45"
          />

          <div className="relative z-10 grid items-center gap-10 px-6 py-10 sm:px-10 sm:py-14 lg:grid-cols-[1.15fr_0.85fr] lg:px-14 lg:py-16">
            <div className="max-w-2xl">
              <p className="mb-4 font-mono text-xs font-semibold tracking-[0.18em] text-cyan-300 uppercase">
                Campus Real-Time Competition Platform
              </p>

              <h1 className="font-display text-4xl font-black leading-[1.03] tracking-tight text-white sm:text-6xl">
                Think fast.
                <br />
                <span className="arena-title-accent">Compete live.</span>
                <br />
                Win the arena.
              </h1>

              <p className="mt-6 max-w-xl text-base leading-relaxed text-slate-200/90">
                High-precision Live Quiz and head-to-head Tug of War engineered for campus
                auditoriums — with server-authoritative timers, verified Student ID check-in,
                private-until-publish results, and instant reconnection.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link to="/play?entry=arena">
                  <Button size="lg" rightIcon={<ArrowRight className="h-4 w-4" />}>
                    Join as Participant
                  </Button>
                </Link>
                <Link to="/play?entry=team">
                  <Button size="lg" variant="amber" leftIcon={<Swords className="h-4 w-4" />}>
                    Join Tug of War
                  </Button>
                </Link>
                <Link to="/admin">
                  <Button size="lg" variant="secondary" leftIcon={<ShieldCheck className="h-4 w-4" />}>
                    Admin Console
                  </Button>
                </Link>
              </div>

              {/* Clean Hairline Metadata Strip (Zero Pill Clutter) */}
              <dl className="mt-9 grid grid-cols-2 gap-4 border-t border-slate-700/70 pt-6 sm:grid-cols-3">
                <div>
                  <dt className="text-[11px] uppercase tracking-wider text-slate-400">Entry Flow</dt>
                  <dd className="mt-1 text-xs font-semibold text-white">
                    Match Code or QR Scan
                  </dd>
                </div>
                <div>
                  <dt className="text-[11px] uppercase tracking-wider text-slate-400">Identity</dt>
                  <dd className="mt-1 text-xs font-semibold text-white">
                    7-Char Student ID Verified
                  </dd>
                </div>
                <div className="col-span-2 sm:col-span-1">
                  <dt className="text-[11px] uppercase tracking-wider text-slate-400">Privacy</dt>
                  <dd className="mt-1 text-xs font-semibold text-white">
                    Private Until Admin Publish
                  </dd>
                </div>
              </dl>
            </div>

            {/* Framed Architectural Preview Card */}
            <div className="relative hidden lg:block">
              <div className="overflow-hidden rounded-2xl border border-slate-700/70 bg-[#070c1b]/85 shadow-2xl backdrop-blur-md">
                <div className="aspect-[16/10] w-full overflow-hidden border-b border-slate-800/80 bg-[#060b18]">
                  <img
                    src="/images/nimbus-hero-arena.jpg"
                    alt="NIMBUS competition arena stage visualization"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover"
                  />
                </div>
                <div className="grid grid-cols-2 divide-x divide-slate-800/90 p-4">
                  <div className="pr-4">
                    <p className="font-mono text-[10px] uppercase tracking-wider text-cyan-300">
                      Format 01
                    </p>
                    <p className="mt-1 font-display text-sm font-bold text-white">Live Quiz</p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Synchronized individual rounds
                    </p>
                  </div>
                  <div className="pl-4">
                    <p className="font-mono text-[10px] uppercase tracking-wider text-amber-300">
                      Format 02
                    </p>
                    <p className="mt-1 font-display text-sm font-bold text-white">Tug of War</p>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Team A vs B · up to 5 per side
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Two Competition Formats Showcase */}
        <section aria-label="Competition formats" className="space-y-5">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="font-mono text-xs font-semibold tracking-[0.16em] text-cyan-300 uppercase">
                Two Live Arenas
              </p>
              <h2 className="mt-1 font-display text-2xl font-black tracking-tight text-white sm:text-3xl">
                Built for Solo Precision &amp; Team Strategy
              </h2>
            </div>
            <p className="max-w-md text-xs leading-relaxed text-slate-400">
              Both formats support server-side question jumbling, Per-Question or Whole-Quiz timers,
              and all four authoritative scoring profiles.
            </p>
          </div>

          <div className="grid gap-6 md:grid-cols-2">
            {/* Live Quiz Card */}
            <Link
              to="/play?entry=arena"
              className="mode-card-3d mode-card-quiz group flex flex-col justify-between p-0!"
            >
              <div>
                <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-slate-800/80 bg-[#060c1a]">
                  <img
                    src="/images/nimbus-live-quiz.jpg"
                    alt="NIMBUS Live Quiz synchronized individual competition arena"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                  />
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#090e1d] via-transparent to-transparent" />
                </div>

                <div className="p-6 sm:p-7">
                  <div className="flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold text-cyan-300">
                      <Trophy className="h-4 w-4" />
                      Individual Competition
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      Configurable Capacity
                    </span>
                  </div>

                  <h3 className="mt-3 font-display text-2xl font-extrabold text-white sm:text-3xl">
                    Live Quiz
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-slate-300">
                    Synchronized question delivery with server-enforced deadlines, live standings,
                    and four configurable scoring profiles — Accuracy Only, Accuracy + Speed,
                    Official PDF Scoring, or Negative Marking.
                  </p>
                </div>
              </div>

              <div className="mx-6 mb-6 flex items-center justify-between border-t border-slate-800/80 pt-4 sm:mx-7 sm:mb-7">
                <span className="text-xs text-slate-400">
                  Per-Question or Whole-Quiz timers
                </span>
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-cyan-300">
                  Enter Arena
                  <ArrowUpRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </span>
              </div>
            </Link>

            {/* Tug of War Card */}
            <Link
              to="/play?entry=team"
              className="mode-card-3d mode-card-tug group flex flex-col justify-between p-0!"
            >
              <div>
                <div className="relative aspect-[16/9] w-full overflow-hidden border-b border-slate-800/80 bg-[#0d0c16]">
                  <img
                    src="/images/nimbus-tug-of-war.jpg"
                    alt="NIMBUS Tug of War Team A vs Team B rope battle arena"
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                  />
                  <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#090e1d] via-transparent to-transparent" />
                </div>

                <div className="p-6 sm:p-7">
                  <div className="flex items-center justify-between gap-3">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold text-amber-300">
                      <Swords className="h-4 w-4" />
                      Team A vs Team B
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      1–5 Players Per Team
                    </span>
                  </div>

                  <h3 className="mt-3 font-display text-2xl font-extrabold text-white sm:text-3xl">
                    Tug of War
                  </h3>
                  <p className="mt-2.5 text-sm leading-relaxed text-slate-300">
                    Two teams compete simultaneously on independently shuffled questions. Every
                    accepted answer shifts the authoritative server rope position according to the
                    selected scoring profile.
                  </p>
                </div>
              </div>

              <div className="mx-6 mb-6 flex items-center justify-between border-t border-slate-800/80 pt-4 sm:mx-7 sm:mb-7">
                <span className="text-xs text-slate-400">
                  Lower aggregate time breaks ties
                </span>
                <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-amber-300">
                  Join Team
                  <ArrowUpRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                </span>
              </div>
            </Link>
          </div>
        </section>

        {/* Auditorium Projector & Operator Stage Banner */}
        <section className="surface-panel overflow-hidden rounded-3xl">
          <div className="grid items-center lg:grid-cols-[1.05fr_0.95fr]">
            <div className="p-7 sm:p-10">
              <p className="font-mono text-xs font-semibold tracking-[0.16em] text-cyan-300 uppercase">
                Stage &amp; Broadcast
              </p>
              <h2 className="mt-2 font-display text-2xl font-black tracking-tight text-white sm:text-3xl">
                Designed for Auditorium Projection &amp; Campus Wi-Fi
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-slate-300">
                Project crisp QR check-in codes, live countdowns, animated Tug of War rope physics,
                and real-time championship leaderboards on big screens while controlling every round
                from the Admin Command Center.
              </p>

              <ul className="mt-6 space-y-3 text-xs text-slate-300">
                <li className="flex items-center gap-2.5">
                  <Clock3 className="h-4 w-4 shrink-0 text-cyan-300" />
                  Server-authoritative clocks, deadlines, and pause/recovery workflows
                </li>
                <li className="flex items-center gap-2.5">
                  <Wifi className="h-4 w-4 shrink-0 text-emerald-300" />
                  Automatic session recovery when student phones briefly lose campus Wi-Fi
                </li>
                <li className="flex items-center gap-2.5">
                  <Lock className="h-4 w-4 shrink-0 text-amber-300" />
                  Strict result privacy until the administrator publishes final outcomes
                </li>
              </ul>

              <div className="mt-7 flex flex-wrap gap-3">
                <Link to="/projector">
                  <Button variant="secondary" leftIcon={<MonitorPlay className="h-4 w-4" />}>
                    Open Projector Stage
                  </Button>
                </Link>
                <Link to="/admin">
                  <Button variant="ghost" rightIcon={<ArrowRight className="h-4 w-4" />}>
                    Launch Admin Console
                  </Button>
                </Link>
              </div>
            </div>

            <div className="h-full min-h-[240px] border-t border-slate-800/80 bg-[#050914] lg:border-t-0 lg:border-l">
              <img
                src="/images/nimbus-projector-stage.jpg"
                alt="NIMBUS auditorium projector broadcast stage display"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
            </div>
          </div>
        </section>

        {/* Clean 3-Step Participation Flow */}
        <section
          aria-label="How competitions run"
          className="surface-panel grid gap-6 rounded-3xl p-6 sm:grid-cols-3 sm:p-8"
        >
          <div>
            <p className="font-mono text-xs font-semibold text-cyan-300">STEP 01</p>
            <p className="mt-1.5 font-display text-base font-bold text-white">Open your match</p>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Scan the projector QR code or enter the competition match code announced by the host.
            </p>
          </div>
          <div className="border-t border-slate-800/80 pt-5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6">
            <p className="font-mono text-xs font-semibold text-cyan-300">STEP 02</p>
            <p className="mt-1.5 font-display text-base font-bold text-white">
              Verify Student ID
            </p>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Enter your 7-character campus Student ID (distinct from class Roll Number) and select
              Team A or Team B for Tug of War.
            </p>
          </div>
          <div className="border-t border-slate-800/80 pt-5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6">
            <p className="font-mono text-xs font-semibold text-cyan-300">STEP 03</p>
            <p className="mt-1.5 font-display text-base font-bold text-white">
              Compete &amp; Review
            </p>
            <p className="mt-2 text-xs leading-relaxed text-slate-400">
              Submit answers within authoritative server timers and view your private personal score
              and answer breakdown once results are published.
            </p>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
