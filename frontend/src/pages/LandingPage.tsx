import {
  ArrowRight,
  Layers,
  MonitorPlay,
  ShieldCheck,
  Swords,
  Trophy,
  Zap,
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
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as WorkerHealthResponse;
      })
      .then((data) => {
        if (data?.ok) {
          setHealth(data);
        }
      })
      .catch(() => {
        setHealth(null);
      })
      .finally(() => {
        setHealthChecking(false);
      });

    return () => controller.abort();
  }, []);

  const shellConnection: ConnectionHealthState = healthChecking
    ? 'CONNECTING'
    : health?.ok
      ? 'CONNECTED'
      : 'READY';
  const shellDetail = healthChecking
    ? 'Checking Worker…'
    : health?.ok
      ? `API Online (${health.environment})`
      : 'Frontend Shell Ready';

  return (
    <AppShell connectionState={shellConnection} connectionDetail={shellDetail}>
      <div className="flex flex-col gap-8">
        {/* Hero */}
        <section className="relative overflow-hidden rounded-3xl border border-slate-800/90 bg-gradient-to-br from-arena-surface via-arena-bg to-arena-elevated p-6 sm:p-10">
          <div className="max-w-3xl">
            <div className="mb-4 flex flex-wrap items-center gap-2">
              <StatusBadge label="RGUKT Ongole Buildathon 2.0" tone="cyan" pulse />
              <StatusBadge label="Real-Time Esports Engine" tone="amber" />
            </div>
            <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight text-white">
              Compete Live at{' '}
              <span className="bg-gradient-to-r from-cyan-300 via-cyan-200 to-amber-300 bg-clip-text text-transparent">
                NIMBUS Arena
              </span>
            </h1>
            <p className="mt-4 max-w-2xl text-sm sm:text-base leading-relaxed text-slate-300">
              Authoritative real-time multiplayer competitions built on Cloudflare Durable Objects.
              Join 500-player Live Quiz arenas or 5v5 Tug of War showdowns straight from your
              browser with instant reconnection recovery.
            </p>

            <div className="mt-6 flex flex-wrap gap-3">
              <Link to="/play">
                <Button size="lg" leftIcon={<Swords className="h-4 w-4" />}>
                  Join Student Arena
                </Button>
              </Link>
              <Link to="/admin">
                <Button variant="secondary" size="lg" leftIcon={<ShieldCheck className="h-4 w-4" />}>
                  Open Admin Console
                </Button>
              </Link>
              <Link to="/projector">
                <Button variant="ghost" size="lg" leftIcon={<MonitorPlay className="h-4 w-4" />}>
                  Projector View
                </Button>
              </Link>
            </div>
          </div>

          <div className="mt-8 grid gap-3 sm:grid-cols-3 border-t border-slate-800/80 pt-6">
            <div className="rounded-2xl bg-arena-bg/60 border border-slate-800/80 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Worker Health
              </p>
              <div className="mt-1.5">
                {healthChecking ? (
                  <LoadingIndicator size="sm" label="Probing /health…" />
                ) : health ? (
                  <p className="font-mono text-sm text-emerald-300">
                    {health.service} ({health.environment})
                  </p>
                ) : (
                  <p className="text-sm text-slate-300">Standby (run Worker dev on :8787)</p>
                )}
              </div>
            </div>

            <div className="rounded-2xl bg-arena-bg/60 border border-slate-800/80 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Realtime Transport
              </p>
              <p className="mt-1.5 font-mono text-sm text-cyan-300">
                WebSocket v1.0 • Server Authoritative
              </p>
            </div>

            <div className="rounded-2xl bg-arena-bg/60 border border-slate-800/80 p-4">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                PWA Policy
              </p>
              <p className="mt-1.5 font-mono text-sm text-amber-300">
                Static Shell Only • NetworkOnly API
              </p>
            </div>
          </div>
        </section>

        {/* Competition Formats */}
        <section className="grid gap-5 md:grid-cols-2">
          <Card
            title="Live Quiz Championship"
            subtitle="Simultaneous mass competition for up to 500 students"
            highlight="cyan"
            headerAction={<MatchTypeBadge gameType="LIVE_QUIZ" mode="COMPETITION" />}
          >
            <ul className="space-y-2 text-sm text-slate-300">
              <li className="flex items-start gap-2">
                <Zap className="mt-0.5 h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                <span>Official 60s or 120s server timers with host-paced advancement.</span>
              </li>
              <li className="flex items-start gap-2">
                <Trophy className="mt-0.5 h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                <span>500 base points + remaining whole seconds; lower total time breaks ties.</span>
              </li>
            </ul>
            <div className="mt-5">
              <Link to="/play" className="inline-flex items-center gap-1.5 text-xs font-semibold text-cyan-300 hover:text-cyan-200">
                <span>Enter Live Quiz Lobby</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          </Card>

          <Card
            title="Tug of War Arena"
            subtitle="High-velocity 2-team duel (1 to 5 players per team)"
            highlight="amber"
            headerAction={<MatchTypeBadge gameType="TUG_OF_WAR" mode="COMPETITION" />}
          >
            <ul className="space-y-2 text-sm text-slate-300">
              <li className="flex items-start gap-2">
                <Swords className="mt-0.5 h-4 w-4 text-amber-400 shrink-0" aria-hidden="true" />
                <span>Independently shuffled persistent question queues for every player.</span>
              </li>
              <li className="flex items-start gap-2">
                <Trophy className="mt-0.5 h-4 w-4 text-amber-400 shrink-0" aria-hidden="true" />
                <span>Correct answers pull the rope; aggregate time breaks equal team scores.</span>
              </li>
            </ul>
            <div className="mt-5">
              <Link to="/play" className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300 hover:text-amber-200">
                <span>Select Team & Join Match</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </div>
          </Card>
        </section>

        {/* Operator & Stage Modules */}
        <section className="grid gap-4 sm:grid-cols-3">
          <Card title="Admin Console" subtitle="Match creation & live host controls">
            <p className="text-xs leading-relaxed text-slate-400">
              Configure official Competition rules or isolated Custom matches, manage pause/recover
              lifecycle, and track DynamoDB archive delivery.
            </p>
            <Link to="/admin" className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200 hover:text-cyan-300">
              <span>Launch Admin Console</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </Card>

          <Card title="Question Packs" subtitle="Author, validate & import bundles">
            <p className="text-xs leading-relaxed text-slate-400">
              Prepare schema-validated question bundles for both game engines with JSON import/export
              ready for match creation.
            </p>
            <Link to="/questions" className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200 hover:text-cyan-300">
              <span>Manage Question Packs</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </Card>

          <Card title="Projector Stage" subtitle="Big-screen leaderboard & rope UI">
            <p className="text-xs leading-relaxed text-slate-400">
              High-contrast hall projection displaying live team tug telemetry, standings, and reveal-safe
              competition countdowns.
            </p>
            <Link to="/projector" className="mt-4 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-200 hover:text-cyan-300">
              <span>Open Projector Screen</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </Card>
        </section>

        {/* Foundation indicator */}
        <div className="flex items-center justify-between rounded-2xl border border-slate-800/80 bg-arena-surface/60 px-4 py-3 text-xs text-slate-400">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-cyan-400" aria-hidden="true" />
            <span>Step 1 Frontend Foundation Active — Design System, Browser Contracts & Static-Shell PWA</span>
          </div>
          <span className="hidden sm:inline font-mono text-slate-500">branch: frontend</span>
        </div>
      </div>
    </AppShell>
  );
}
