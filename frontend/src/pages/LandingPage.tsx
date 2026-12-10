import {
  ArrowUpRight, Activity, Layers3, MonitorPlay, ShieldCheck, Swords, Trophy, Zap,
  Users, Radio, Sparkles, ChevronRight, Globe2,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/layout/AppShell';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import type { ConnectionHealthState } from '../components/ui/ConnectionStatus';
import { LoadingIndicator } from '../components/ui/LoadingIndicator';
import { MatchTypeBadge, StatusBadge } from '../components/ui/StatusBadge';
import type { WorkerHealthResponse } from '../contracts/api';

export function LandingPage() {
  const [health, setHealth] = useState<WorkerHealthResponse | null>(null);
  const [healthChecking, setHealthChecking] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/health', { cache: 'no-store', signal: controller.signal })
      .then(async (res) => res.ok ? (await res.json()) as WorkerHealthResponse : null)
      .then((data) => setHealth(data?.ok ? data : null))
      .catch(() => setHealth(null))
      .finally(() => setHealthChecking(false));
    return () => controller.abort();
  }, []);

  const shellConnection: ConnectionHealthState = healthChecking
    ? 'CONNECTING' : health?.ok ? 'CONNECTED' : 'READY';

  return (
    <AppShell connectionState={shellConnection}
      connectionDetail={healthChecking ? 'Checking arena systems…' : health?.ok ? 'Arena systems online' : 'Frontend shell ready'}>
      <div className="space-y-8 sm:space-y-10">
        <section className="nimbus-hero relative isolate overflow-hidden rounded-[2rem] border border-white/10">
          <div className="hero-grid" aria-hidden="true" />
          <div className="hero-orb hero-orb-cyan" aria-hidden="true" />
          <div className="hero-orb hero-orb-violet" aria-hidden="true" />
          <div className="hero-orb hero-orb-amber" aria-hidden="true" />
          <div className="hero-scanline" aria-hidden="true" />
          <div className="relative z-10 grid items-center gap-10 px-6 py-9 sm:px-10 sm:py-12 lg:grid-cols-[1.1fr_.9fr] lg:px-14 lg:py-16">
            <div className="max-w-2xl">
              <div className="mb-6 flex flex-wrap items-center gap-2">
                <StatusBadge label="RGUKT Ongole · Buildathon 2.0" tone="cyan" pulse />
                <StatusBadge label="Real-time competition" tone="amber" />
              </div>
              <p className="mb-3 flex items-center gap-2 text-[11px] font-bold uppercase tracking-[.28em] text-cyan-200/75">
                <span className="h-px w-8 bg-cyan-300/70" /> The arena is yours
              </p>
              <h1 className="text-4xl font-black leading-[1.04] tracking-[-.045em] text-white sm:text-6xl xl:text-7xl">
                Think fast.<br />
                <span className="hero-title-gradient">Play together.</span><br />
                Win the arena.
              </h1>
              <p className="mt-6 max-w-xl text-sm leading-7 text-slate-300 sm:text-base">
                NIMBUS brings students into one live competition space — from high-speed quizzes
                to head-to-head Tug of War. Every answer counts. Every second matters.
              </p>
              <div className="mt-8 flex flex-col gap-3 sm:flex-row">
                <Link to="/play"><Button size="lg" leftIcon={<Swords className="h-4 w-4" />}>Enter Student Arena</Button></Link>
                <Link to="/admin"><Button size="lg" variant="secondary" leftIcon={<ShieldCheck className="h-4 w-4" />}>Admin sign in</Button></Link>
              </div>
              <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-400">
                <span className="inline-flex items-center gap-2"><Zap className="h-3.5 w-3.5 text-cyan-300" /> Server-authoritative scoring</span>
                <span className="inline-flex items-center gap-2"><Radio className="h-3.5 w-3.5 text-emerald-300" /> Live WebSocket transport</span>
                <span className="inline-flex items-center gap-2"><Globe2 className="h-3.5 w-3.5 text-violet-300" /> Browser-first · PWA</span>
              </div>
            </div>

            <div className="hero-stage relative mx-auto w-full max-w-[510px]" aria-label="Abstract three-dimensional NIMBUS arena illustration">
              <div className="stage-halo" />
              <div className="stage-ring stage-ring-one" />
              <div className="stage-ring stage-ring-two" />
              <div className="stage-ring stage-ring-three" />
              <div className="stage-platform">
                <div className="platform-top">
                  <div className="platform-core"><span>N</span></div>
                  <div className="platform-crosshair" />
                </div>
                <div className="platform-side" />
              </div>
              <div className="stage-card stage-card-top">
                <span className="stage-card-icon"><Trophy className="h-4 w-4" /></span>
                <span><b>LIVE QUIZ</b><small>500 players · One arena</small></span>
                <span className="stage-live-dot" />
              </div>
              <div className="stage-card stage-card-bottom">
                <span className="stage-card-icon amber"><Swords className="h-4 w-4" /></span>
                <span><b>TUG OF WAR</b><small>Two teams · One champion</small></span>
                <ChevronRight className="ml-auto h-4 w-4 text-amber-200" />
              </div>
              <div className="stage-float stage-float-a"><Activity className="h-4 w-4" /><span>REAL TIME</span></div>
              <div className="stage-float stage-float-b"><Sparkles className="h-4 w-4" /></div>
              <div className="stage-floor" />
            </div>
          </div>
          <div className="hero-bottomline relative z-10 flex flex-wrap items-center justify-between gap-3 border-t border-white/10 px-6 py-4 sm:px-10">
            <span className="text-[10px] font-semibold uppercase tracking-[.2em] text-slate-500">One platform · Two competition formats</span>
            <span className="font-mono text-[10px] text-cyan-200/70">NIMBUS / ARENA_01</span>
          </div>
        </section>

        <section className="grid gap-4 md:grid-cols-2">
          <Link to="/play" className="game-card game-card-cyan group">
            <div className="game-card-glow" />
            <div className="relative z-10 flex items-start justify-between gap-4">
              <div className="game-symbol"><Trophy className="h-6 w-6" /></div>
              <MatchTypeBadge gameType="LIVE_QUIZ" mode="COMPETITION" />
            </div>
            <div className="relative z-10 mt-8">
              <p className="text-[10px] font-bold uppercase tracking-[.24em] text-cyan-200/70">Precision · Speed · Knowledge</p>
              <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">Live Quiz Championship</h2>
              <p className="mt-3 max-w-md text-sm leading-6 text-slate-300">One question for everyone at once. Official 60 or 120 second rounds, fast scoring and a live leaderboard.</p>
              <span className="mt-6 inline-flex items-center gap-2 text-sm font-bold text-cyan-200">Enter quiz lobby <ArrowUpRight className="h-4 w-4 transition-transform group-hover:-translate-y-1 group-hover:translate-x-1" /></span>
            </div>
            <div className="quiz-visual" aria-hidden="true"><div className="quiz-orbit" /><div className="quiz-core">?</div><span className="quiz-dot qd1" /><span className="quiz-dot qd2" /><span className="quiz-dot qd3" /></div>
          </Link>

          <Link to="/play" className="game-card game-card-amber group">
            <div className="game-card-glow" />
            <div className="relative z-10 flex items-start justify-between gap-4">
              <div className="game-symbol amber"><Swords className="h-6 w-6" /></div>
              <MatchTypeBadge gameType="TUG_OF_WAR" mode="COMPETITION" />
            </div>
            <div className="relative z-10 mt-8">
              <p className="text-[10px] font-bold uppercase tracking-[.24em] text-amber-200/70">Teamwork · Accuracy · Momentum</p>
              <h2 className="mt-2 text-2xl font-extrabold tracking-tight text-white sm:text-3xl">Tug of War Arena</h2>
              <p className="mt-3 max-w-md text-sm leading-6 text-slate-300">Two teams compete through independently shuffled question queues. Correct answers move the rope toward victory.</p>
              <span className="mt-6 inline-flex items-center gap-2 text-sm font-bold text-amber-200">Choose your team <ArrowUpRight className="h-4 w-4 transition-transform group-hover:-translate-y-1 group-hover:translate-x-1" /></span>
            </div>
            <div className="tug-visual" aria-hidden="true"><div className="tug-rope" /><div className="tug-knot" /><span className="tug-team tug-a">A</span><span className="tug-team tug-b">B</span></div>
          </Link>
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          <Card title="Host & Admin" subtitle="Control the competition" className="module-card">
            <ShieldCheck className="mb-4 h-5 w-5 text-cyan-300" />
            <p className="text-xs leading-6 text-slate-400">Create matches, configure official rules, manage rounds and publish results through authenticated controls.</p>
            <Link to="/admin" className="mt-5 inline-flex items-center gap-2 text-xs font-bold text-cyan-200">Open admin access <ArrowUpRight className="h-3.5 w-3.5" /></Link>
          </Card>
          <Card title="Question Packs" subtitle="Build your question library" className="module-card">
            <Layers3 className="mb-4 h-5 w-5 text-violet-300" />
            <p className="text-xs leading-6 text-slate-400">Organize, validate and prepare reusable question sets for both competition formats.</p>
            <Link to="/questions" className="mt-5 inline-flex items-center gap-2 text-xs font-bold text-violet-200">Explore question packs <ArrowUpRight className="h-3.5 w-3.5" /></Link>
          </Card>
          <Card title="Projector Stage" subtitle="Made for the big screen" className="module-card">
            <MonitorPlay className="mb-4 h-5 w-5 text-amber-300" />
            <p className="text-xs leading-6 text-slate-400">A high-contrast stage view for hall displays, standings and the Tug of War rope animation.</p>
            <Link to="/projector" className="mt-5 inline-flex items-center gap-2 text-xs font-bold text-amber-200">Open projector view <ArrowUpRight className="h-3.5 w-3.5" /></Link>
          </Card>
        </section>

        <section className="system-strip">
          <div className="flex items-center gap-3"><span className="system-strip-icon"><Activity className="h-4 w-4" /></span><div><p className="text-sm font-semibold text-slate-200">Arena system status</p><p className="text-xs text-slate-500">{healthChecking ? 'Checking Worker health…' : health?.ok ? `Connected · ${health.environment} · ${health.region}` : 'Frontend is ready · live services are in standby'}</p></div></div>
          <div className="flex flex-wrap items-center gap-4 text-[10px] font-mono uppercase tracking-wider text-slate-500"><span className="inline-flex items-center gap-1.5"><span className={health?.ok ? 'status-light on' : 'status-light'} />{health?.ok ? 'API online' : 'API standby'}</span><span>WS / 1.0</span><span>Cloudflare DO</span></div>
        </section>
      </div>
    </AppShell>
  );
}
