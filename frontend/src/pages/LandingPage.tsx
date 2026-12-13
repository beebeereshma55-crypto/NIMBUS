import {
  ArrowRight,
  ArrowUpRight,
  MonitorPlay,
  ShieldCheck,
  Swords,
  Trophy,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';

export function LandingPage() {
  return (
    <AppShell>
      <div className="space-y-10 sm:space-y-14">
        {/* Cinematic 3D Esports Hero Stage */}
        <section className="surface-stage relative isolate overflow-hidden rounded-3xl">
          <div className="arena-horizon-grid" aria-hidden="true" />

          <div className="relative z-10 grid items-center gap-10 px-6 py-10 sm:px-10 sm:py-14 lg:grid-cols-[1.12fr_0.88fr] lg:px-14 lg:py-16">
            <div className="max-w-2xl">
              <div className="mb-5 flex flex-wrap items-center gap-2.5 text-xs font-semibold text-cyan-300">
                <span>RGUKT Ongole</span>
                <span aria-hidden="true" className="text-slate-600">
                  ·
                </span>
                <span className="text-slate-300">Buildathon 2.0 Competition Arena</span>
              </div>

              <h1 className="font-display text-4xl font-black leading-[1.04] tracking-tight text-white sm:text-6xl">
                Think fast.
                <br />
                <span className="arena-title-accent">Compete live.</span>
                <br />
                Win the arena.
              </h1>

              <p className="mt-6 max-w-xl text-base leading-relaxed text-slate-300">
                Real-time multiplayer Live Quiz and Tug of War built for campus competitions—with
                server-authoritative timers, instant reconnection, and big-screen projection.
              </p>

              <div className="mt-8 flex flex-wrap items-center gap-3">
                <Link to="/play?entry=arena">
                  <Button size="md" rightIcon={<ArrowRight className="h-4 w-4" />}>
                    Join as Participant
                  </Button>
                </Link>
                <Link to="/admin">
                  <Button size="md" variant="secondary" leftIcon={<ShieldCheck className="h-4 w-4" />}>
                    Admin Console
                  </Button>
                </Link>
                <Link to="/projector">
                  <Button size="md" variant="ghost" leftIcon={<MonitorPlay className="h-4 w-4" />}>
                    Projector
                  </Button>
                </Link>
              </div>

              <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-slate-800/80 pt-5 text-xs text-slate-400">
                <span>No student account required</span>
                <span aria-hidden="true" className="hidden text-slate-700 sm:inline">
                  ·
                </span>
                <span>Join by match code or QR scan</span>
                <span aria-hidden="true" className="hidden text-slate-700 sm:inline">
                  ·
                </span>
                <span>7-digit Student ID validation</span>
              </div>
            </div>

            {/* Dimensional 3D Arena Composition */}
            <div
              className="hero-arena-3d relative mx-auto w-full max-w-[500px]"
              aria-label="NIMBUS 3D competition arena stage"
            >
              <div className="arena-ambient-core" aria-hidden="true" />
              <div className="arena-orbit-ring arena-orbit-outer" aria-hidden="true" />
              <div className="arena-orbit-ring arena-orbit-mid" aria-hidden="true" />
              <div className="arena-orbit-ring arena-orbit-inner" aria-hidden="true" />

              <div className="arena-pedestal" aria-hidden="true">
                <div className="arena-pedestal-base" />
                <div className="arena-pedestal-deck">
                  <div className="arena-emblem">
                    <span>N</span>
                  </div>
                </div>
              </div>

              <div className="arena-stage-tile arena-stage-tile-top">
                <span className="grid h-9 w-9 place-items-center rounded-xl bg-cyan-400/15 text-cyan-300">
                  <Trophy className="h-4 w-4" />
                </span>
                <div>
                  <p className="font-display text-xs font-bold tracking-wide text-white">Live Quiz</p>
                  <p className="text-[11px] text-slate-400">Up to 500 participants · 60s / 120s</p>
                </div>
              </div>

              <div className="arena-stage-tile arena-stage-tile-bottom">
                <span className="grid h-9 w-9 place-items-center rounded-xl bg-amber-400/15 text-amber-300">
                  <Swords className="h-4 w-4" />
                </span>
                <div>
                  <p className="font-display text-xs font-bold tracking-wide text-white">Tug of War</p>
                  <p className="text-[11px] text-slate-400">Team A vs Team B · 1–5 per side</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Dimensional Game Mode Showcase */}
        <section aria-label="Competition modes" className="grid gap-6 md:grid-cols-2">
          <Link
            to="/play?entry=arena"
            className="mode-card-3d mode-card-quiz group flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between gap-3">
                <div className="grid h-12 w-12 place-items-center rounded-2xl border border-cyan-400/30 bg-cyan-400/12 text-cyan-300">
                  <Trophy className="h-5 w-5" />
                </div>
                <span className="text-xs font-semibold text-cyan-300">Individual · 500 Capacity</span>
              </div>

              <h2 className="mt-7 font-display text-2xl font-extrabold text-white sm:text-3xl">
                Live Quiz
              </h2>
              <p className="mt-3 max-w-md text-sm leading-relaxed text-slate-300">
                Every student sees the same question simultaneously. Correct answers earn 500 base
                points plus remaining whole seconds, with ties broken by lower total answer time.
              </p>
            </div>

            <div className="mt-8 flex items-center justify-between border-t border-slate-800/80 pt-5">
              <span className="text-xs text-slate-400">Host-paced rounds · Official 60s or 120s timer</span>
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-cyan-300">
                Enter Arena
                <ArrowUpRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
              </span>
            </div>
          </Link>

          <Link
            to="/play?entry=team"
            className="mode-card-3d mode-card-tug group flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between gap-3">
                <div className="grid h-12 w-12 place-items-center rounded-2xl border border-amber-400/30 bg-amber-400/12 text-amber-300">
                  <Swords className="h-5 w-5" />
                </div>
                <span className="text-xs font-semibold text-amber-300">Team Battle · 1–5 per Team</span>
              </div>

              <h2 className="mt-7 font-display text-2xl font-extrabold text-white sm:text-3xl">
                Tug of War
              </h2>
              <p className="mt-3 max-w-md text-sm leading-relaxed text-slate-300">
                Two teams answer independently shuffled questions in real time. Each correct answer
                adds team points and pulls the arena rope toward victory.
              </p>

              {/* Compact dimensional rope visual preview */}
              <div className="mt-6 rounded-xl border border-slate-800/90 bg-[#070b18]/85 px-4 py-3" aria-hidden="true">
                <div className="flex items-center justify-between text-[11px] font-semibold">
                  <span className="text-cyan-300">Team A</span>
                  <span className="text-slate-500">Server-Driven Rope</span>
                  <span className="text-amber-300">Team B</span>
                </div>
                <div className="relative mt-2.5 h-2 rounded-full bg-slate-800">
                  <div className="absolute inset-y-0 left-0 w-1/2 rounded-l-full bg-gradient-to-r from-cyan-400/50 to-transparent" />
                  <div className="absolute inset-y-0 right-0 w-1/2 rounded-r-full bg-gradient-to-l from-amber-400/50 to-transparent" />
                  <div className="absolute left-[46%] top-1/2 h-4 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-sm bg-amber-300 shadow-[0_0_12px_rgba(251,191,36,0.65)]" />
                </div>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-between border-t border-slate-800/80 pt-5">
              <span className="text-xs text-slate-400">Shuffled per player · Lower aggregate time breaks ties</span>
              <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-amber-300">
                Join Team
                <ArrowUpRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
              </span>
            </div>
          </Link>
        </section>

        {/* Clean 3-Step Participation Flow */}
        <section
          aria-label="How competitions run"
          className="surface-panel grid gap-6 rounded-2xl p-6 sm:grid-cols-3 sm:p-8"
        >
          <div>
            <p className="font-display text-sm font-bold text-white">01. Open your match</p>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              Scan the projector QR code or enter the match code provided by the event host.
            </p>
          </div>
          <div className="border-t border-slate-800/80 pt-5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6">
            <p className="font-display text-sm font-bold text-white">02. Enter student details</p>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              Provide your display name, 7-digit Student ID, and select Team A or B for Tug of War.
            </p>
          </div>
          <div className="border-t border-slate-800/80 pt-5 sm:border-t-0 sm:border-l sm:pt-0 sm:pl-6">
            <p className="font-display text-sm font-bold text-white">03. Play in real time</p>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              Answer within server deadlines, reconnect seamlessly if Wi-Fi drops, and track live standings.
            </p>
          </div>
        </section>
      </div>
    </AppShell>
  );
}
